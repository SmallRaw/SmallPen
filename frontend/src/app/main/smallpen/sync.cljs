;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.sync
  (:require
   [app.common.data :as d]
   [app.common.files.helpers :as cfh]
   [app.common.geom.point :as gpt]
   [app.common.transit :as t]
   [app.common.types.tokens-lib :as ctob]
   [app.common.uuid :as uuid]
   [app.main.data.changes :as-alias dch]
   [app.main.data.helpers :as dsh]
   [app.main.data.notifications :as ntf]
   [app.main.data.persistence :as dps]
   [app.main.data.workspace :as-alias dw]
   [app.main.data.workspace.common :as dwc]
   [app.main.data.workspace.undo :as dwu]
   [app.main.data.workspace.viewport :as dwv]
   [app.main.features.pointer-map :as fpmap]
   [app.main.smallpen.backend :refer [endpoint
                                      own-revisions
                                      post-json
                                      update-revision!
                                      workspace-promise]]
   [app.main.smallpen.runtime :refer [enabled? workspace-state]]
   [app.main.smallpen.workspace :refer [history-cleared-key
                                        project-file
                                        session-storage
                                        workspace]]
   [app.main.store :as st]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [clojure.datafy :refer [datafy]]
   [clojure.string :as str]
   [potok.v2.core :as ptk]))

(defonce ^:private event-source (atom nil))

(defonce external-reconciliation? (atom false))

;; Every Package write moves the revision, so writes go out one at a time:
;; a commit is based on the revision left by the write before it.
(defonce ^:private write-queue (atom (js/Promise.resolve nil)))

;; Runtime ids of Media uploaded for a shape (Penpot's `:is-local`) that no
;; saved change references yet.
(defonce local-media (atom #{}))

(defn serialized-write
  "Start the Package write `start` (a thunk returning a promise) once every
  earlier write has settled. A Media import that lands while a commit is in
  flight moves the revision under it, and the Background then rejects the
  commit as stale (409)."
  [start]
  (let [result (.then @write-queue (fn [_] (start)))]
    (reset! write-queue
            (-> result
                (.then (fn [{:keys [revision]}]
                         (when revision
                           (swap! own-revisions
                                  #(->> (conj % revision) (take-last 64) (vec))))))
                (.catch (constantly nil))))
    result))

;; DSE-R11: change types that alter source STRUCTURE (as opposed to attribute
;; edits). When one commits while a generated page is open, the projection of
;; that page is stale and gets re-derived.
(def ^:private structural-change-types
  #{"add-obj" "del-obj" "mov-objects" "reorder-children" "reg-objects"
    "add-component" "del-component" "add-page" "del-page" "mov-page"})

(defn generated-page?
  "True for the generated Components overview page, which can never be a
  write destination."
  [page]
  (true? (get-in page [:plugin-data :smallpen "components-page"])))

(defn unmeasured-text?
  "True when a frame holds a text that has no `position-data` yet. Packages
  do not store that derived attribute; until the viewport measures the text
  it renders as a `foreignObject`, which taints the rasterizer canvas.
  Empty texts are never measured."
  [objects frame-id]
  (and (enabled?)
       (boolean
        (some #(and (cfh/text-shape? %) (nil? (:position-data %)))
              (cfh/get-children-with-self objects frame-id)))))

(defn- generated-page-open?
  "True when the page currently open is a generated (projection-only) page."
  []
  (let [state   (deref st/state)
        page-id (:current-page-id state)
        file-id (:current-file-id state)]
    (and (some? page-id)
         (some? file-id)
         (generated-page?
          (get-in state [:files (uuid/parse (str file-id))
                         :data :pages-index page-id])))))

(defn- replace-projected-file
  "Swap the projected file data in place. Deterministic runtime ids keep open
  selections, undo entries and the current page valid across the swap."
  [file]
  (ptk/reify ::replace-projected-file
    ptk/UpdateEvent
    (update [_ state]
      ;; WebGL rebuilds its native model when vern changes. Replacing only
      ;; :data updates SVG but leaves WebGL drawing the previous projection.
      (let [vern (inc (max (or (:vern file) 0)
                           (get-in state [:files (:id file) :vern] 0)))]
        (update state :files assoc (:id file) (assoc file :vern vern))))))

(defn- center-viewport-on-selection
  []
  (ptk/reify ::center-viewport-on-selection
    ptk/WatchEvent
    (watch [_ state _]
      (let [page-id  (:current-page-id state)
            file-id  (:current-file-id state)
            selected (first (get-in state [:workspace-local :selected]))
            shape    (when (and selected page-id file-id)
                       (get-in state [:files (uuid/parse (str file-id))
                                      :data :pages-index page-id
                                      :objects selected]))]
        (when shape
          (rx/of (dwv/update-viewport-position-center
                  (gpt/point (+ (:x shape) (/ (or (:width shape) 0) 2))
                             (+ (:y shape) (/ (or (:height shape) 0) 2))))))))))

(def ^:private undo-settle-ms 2500)

(defn- settled-undo-stack
  "The undo stack to keep once the renderer's follow-up commits after a
  re-projection have settled. Those ride-alongs (text measurement, touched
  bookkeeping) are not user work; when they land after an undo they truncate
  the redo tail. The captured stack comes back only when it had a redo tail
  that newer entries replaced (not a redo of it), every entry up to its
  index is still in place, and the user has not undone into the newer
  entries. Otherwise current wins."
  [captured current]
  (let [index     (get captured :index -1)
        items     (vec (get captured :items []))
        kept      (inc index)
        cur-items (vec (get current :items []))
        cur-index (get current :index -1)]
    (if (and (< kept (count items))
             (< kept (count cur-items))
             (= cur-index (dec (count cur-items)))
             (not= (nth cur-items kept) (nth items kept))
             (= (subvec items 0 kept) (subvec cur-items 0 kept)))
      captured
      current)))

(defn- user-edit?
  "A local commit that opens its own undo entry. The renderer's follow-ups
  after a re-projection (text measurement, layout reflow) save no undo or
  stack onto the current entry."
  [commit]
  (boolean
   (and (= :local (:source commit))
        (:save-undo? commit)
        (not (:stack-undo? commit))
        (seq (:undo-changes commit)))))

(defn- restore-undo-stack
  "Once the renderer's follow-up commits after the swap (`swapped`) have
  settled, put back the undo stack captured before the re-projection (see
  `settled-undo-stack`). A user edit since the capture truncates the redo
  tail on purpose and cancels the restore, as does leaving the workspace. A
  restore never applies to a different file than the one it was captured on."
  [file-id undo-stack swapped stream]
  (->> swapped
       (rx/take 1)
       (rx/mapcat (fn [_] (rx/timer undo-settle-ms)))
       (rx/map (fn [_]
                 (ptk/reify ::restore-undo-stack!
                   ptk/UpdateEvent
                   (update [_ state]
                     (if (= file-id (:current-file-id state))
                       (update state :workspace-undo
                               #(settled-undo-stack undo-stack %))
                       state)))))
       (rx/take-until
        (rx/merge
         (->> stream
              (rx/filter (ptk/type? ::dch/commit))
              (rx/map deref)
              (rx/filter user-edit?))
         (rx/filter (ptk/type? ::dw/finalize-workspace) stream)))))

(defn- current-projection?
  "A re-projection result applies only to the file it was requested for and
  only while it still matches the revision the workspace is on."
  [file-id snapshot]
  (let [{current-file :file-id current-revision :revision} @workspace-state]
    (and (= (str file-id) current-file)
         (some? (:revision snapshot))
         (= (:revision snapshot) current-revision))))

(defn- reproject-generated-page
  "Re-fetch the Package snapshot and swap the projected file data in place so
  the open generated page reflects the committed source. Waits for pending
  persistence first, then recenters the viewport on the current selection
  (e.g. the just-created component) so the new content is on screen. Token
  resyncs pass {:recenter? false}: the user stays where they are and keeps
  reading the panorama while the other combination columns update.

  A newer re-projection cancels this one, and a snapshot that no longer
  matches the current revision is dropped, so results never land out of
  order."
  [{:keys [recenter?] :or {recenter? true}}]
  (ptk/reify ::reproject-generated-page
    ptk/WatchEvent
    (watch [_ state stream]
      (let [file-id    (:current-file-id state)
            undo-stack (get state :workspace-undo)]
        (when (and (enabled?) file-id)
          (let [swapped (->> (dps/wait-persisted 15000)
                             (rx/mapcat (fn [_]
                                          (reset! workspace-promise nil)
                                          (->> (workspace)
                                               (rx/from)
                                               (rx/filter #(current-projection? file-id %))
                                               (rx/map
                                                (fn [snapshot]
                                                  (project-file
                                                   snapshot
                                                   (uuid/parse (str file-id))
                                                   (or (:libraries snapshot) []))))
                                               ;; Same pointer resolution as the boot path
                                               ;; (data.workspace/resolve-file): projected
                                               ;; files carry lazy pointers that must be
                                               ;; materialized before entering the store.
                                               (rx/mapcat
                                                (fn [file]
                                                  (->> (fpmap/resolve-file file)
                                                       (rx/map :data)
                                                       (rx/map (fn [data]
                                                                 (assoc file :data (d/removem (comp t/pointer? val) data)))))))
                                               (rx/map replace-projected-file))))
                             (rx/take-until
                              (rx/filter (ptk/type? ::reproject-generated-page) stream))
                             (rx/share))]
            (rx/merge
             (rx/mapcat (fn [event]
                          (if recenter?
                            (rx/of event (center-viewport-on-selection))
                            (rx/of event)))
                        swapped)
             (restore-undo-stack file-id undo-stack swapped stream))))))))

;; DSE-R26: canonical operations that change Token Cell values or the
;; project's active themes. When such a batch lands while a generated page
;; is open, bound content elsewhere on the board (the other combination
;; columns, alias displays, component and page occurrences) must resync.
(def ^:private token-operation-types
  #{"set-token-value" "set-active-token-themes" "replace-token-library"})

(defn save-acknowledgement
  "Translate a confirmed Package save into Penpot's numeric acknowledgement.
  The content hash remains the canonical revision for local concurrency."
  [response revn]
  (when-not (and (string? (:revision response))
                 (seq (:revision response)))
    (throw (ex-info "Local save response has no package revision"
                    {:type :persistence :code :invalid-save-response})))
  (assoc response :revn (inc (or revn 0))))

(defn- text-layout-change?
  "The renderer re-measures every text it lays out (on open, on a page
  switch, after a font loads) and saves the result as `position-data`.
  The Package derives text layout itself and stores none of it."
  [change]
  (and (= "mod-obj" (some-> (:type change) name))
       (seq (:operations change))
       (every? (fn [operation]
                 (and (= "set" (some-> (:type operation) name))
                      (= "position-data" (some-> (:attr operation) name))))
               (:operations change))))

(defn- no-op-change?
  "Changes the Package has nothing to write for, never sent: Penpot emits a
  `mov-objects` without shapes when a drag ends inside the shapes' own
  parent (the Background rejects an empty node move), and text layout
  measurements."
  [change]
  (or (and (= "mov-objects" (some-> (:type change) name))
           (empty? (:shapes change)))
      (text-layout-change? change)))

(defn- decoration-change?
  "Renderer bookkeeping on a Components page label: labels exist only in
  the projection, so the Package has nothing to write for them."
  [state change]
  (and (= "mod-obj" (some-> (:type change) name))
       (= "decoration"
          (-> (dsh/lookup-page state (:page-id change))
              (get-in [:objects (:id change) :plugin-data :smallpen "components-page"])))))

(defn- shape-layout-offset
  "The shift a generated page draws a source tree with (projection.cljs
  `with-layout-offset`), as {:x :y}."
  [shape]
  (when-let [value (get-in shape [:plugin-data :smallpen "layout-offset"])]
    (let [[x y] (map js/Number (str/split value #" "))]
      (when (and (js/isFinite x) (js/isFinite y))
        {:x x :y y}))))

(defn- tree-layout-offset
  "The layout offset of a shape's tree: its own, else the nearest
  ancestor's (a layer just added inside a variant main has none yet)."
  [objects id]
  (loop [id id]
    (when-let [shape (get objects id)]
      (or (shape-layout-offset shape)
          (when-not (= id (:parent-id shape))
            (recur (:parent-id shape)))))))

(def ^:private parent-geometry-keys
  [:x :y :width :height :rotation :transform :flip-x :flip-y :selrect])

(defn- variant-parent
  "On the Components page, the parent of an edited or added layer of a
  variant main as Penpot holds it now, and the layer itself. Mains move
  freely there (their place is not saved), so the adapter reads a layer's
  place against these, not against where the projection drew them."
  [page change]
  (when (true? (get-in page [:plugin-data :smallpen "components-page"]))
    (let [objects   (:objects page)
          shape     (get objects (:id change))
          parent-id (or (:parent-id shape) (:parent-id change))
          parent    (get objects parent-id)]
      (when (shape-layout-offset parent)
        (cond-> {:id parent-id
                 :geometry (select-keys parent parent-geometry-keys)}
          (some? shape)
          (assoc :child (select-keys shape parent-geometry-keys)))))))

(defn- include-flattened-path
  "A boolean already has the computed path, so flattening can leave content
  out of the diff. Send it before the package drops the operands."
  [change page]
  (let [operations (:operations change)
        content    (get-in page [:objects (:id change) :content])]
    (if (and (some #(and (= :type (:attr %)) (= :path (:val %))) operations)
             (not-any? #(= :content (:attr %)) operations)
             (some? content))
      (update change :operations conj {:type :set :attr :content :val content})
      change)))

(defn with-layout-offsets
  "Attach to each shape edit on a generated page the layout offset its tree
  is drawn with. Penpot reports that copy's page-absolute geometry; the
  adapter removes the offset to map the edit back to the source node. A
  shape added on the Components page (a layer in a variant main) takes its
  tree's offset, and edits there carry their parent's current geometry. A
  shape elsewhere can still carry an offset it inherited from a main, which
  means nothing there."
  [state changes]
  (mapv (fn [change]
          (let [type   (some-> (:type change) name)
                page   (when (contains? #{"mod-obj" "add-obj"} type)
                         (dsh/lookup-page state (:page-id change)))
                offset (cond
                         (not (generated-page? page))
                         nil

                         (= "mod-obj" type)
                         (-> (:objects page)
                             (get (:id change))
                             (shape-layout-offset))

                         (true? (get-in page [:plugin-data :smallpen "components-page"]))
                         (or (tree-layout-offset (:objects page) (:id change))
                             (tree-layout-offset (:objects page) (:parent-id change))))
                parent (when (some? offset) (variant-parent page change))]
            (cond-> change
              (= "mod-obj" type) (include-flattened-path page)
              (some? offset) (assoc :smallpen-layout-offset offset)
              (some? parent) (assoc :smallpen-parent parent))))
        changes))

(defn- rejected-commit?
  "The Background refused the change itself (422): it can never be written
  to the Package. A stale revision (409) or a transport failure is not a
  rejection and keeps Penpot's own persistence handling."
  [cause]
  (let [{:keys [type status]} (ex-data cause)]
    (and (= :smallpen-backend type)
         (= 422 status))))

(defn- rejection-reason
  "Why the Background refused a change, in the user's language when the
  refusal is one a Penpot variant edit can run into."
  [cause]
  (case (some-> (:code (ex-data cause)) name)
    "variant_duplicate_selection" (tr "smallpen.variants.duplicate-selection")
    "variant_value_missing" (tr "smallpen.variants.value-missing")
    "variant_property_name_invalid" (tr "smallpen.variants.property-name-invalid")
    "variant_properties_mismatch" (tr "smallpen.variants.properties-mismatch")
    "variant_in_use" (tr "smallpen.variants.in-use")
    "variant_nested_instance_unsupported" (tr "smallpen.variants.nested-instance")
    "variant_outside_container" (tr "smallpen.variants.outside-container")
    "variant_container_content_unsupported" (tr "smallpen.variants.container-content")
    "component_page_shape_unsupported" (tr "smallpen.variants.page-shape")
    "duplicate_name" (tr "smallpen.save.duplicate-name" (str (get-in (ex-data cause) [:details :name])))
    (str (ex-message cause))))

(defn- drop-rejected-commit
  "Penpot halts autosave for the session after a failed save, so every
  later edit would be lost. A rejected change exists only locally: say so,
  and roll the workspace back to the Package so the next edits build on what
  was saved. Undo entries may target the dropped change, so history goes."
  [cause]
  (ptk/reify ::drop-rejected-commit
    ptk/WatchEvent
    (watch [_ _ _]
      (rx/of (ntf/show
              {:content (tr "smallpen.save.change-rejected" (rejection-reason cause))
               :level :error
               :timeout 15000
               :type :toast})
             dwu/reinitialize-undo
             (reproject-generated-page {:recenter? false})))))

(defn- referenced-local-media
  "The pending `local-media` ids that `changes` refer to."
  [changes]
  (let [pending @local-media]
    (if (empty? pending)
      #{}
      (into #{}
            (filter #(and (uuid? %) (contains? pending %)))
            (tree-seq coll? seq changes)))))

(defn- remove-orphan-media
  "Penpot keeps a pasted or dropped image out of the library (`:is-local`),
  but a Package only has library Media. When the Background refuses the
  change that placed such an upload, nothing uses it any more: remove it so
  the failed paste leaves no library entry behind."
  [changes]
  (if-let [orphans (not-empty (referenced-local-media changes))]
    (->> (serialized-write
          #(post-json "/v1/penpot/commit"
                      {:baseRevision (:revision @workspace-state)
                       :changes (mapv (fn [id] {:type :del-media :id id}) orphans)
                       :commitId (str (uuid/next))}))
         (rx/from)
         (rx/tap (fn [response]
                   (swap! local-media #(reduce disj % orphans))
                   (update-revision! response)))
         (rx/map (constantly nil))
         (rx/catch (fn [cause]
                     (js/console.error "SmallPen could not remove unused Media" cause)
                     (rx/of nil))))
    (rx/of nil)))

(defn- reprojection-options
  "One refresh per save. Token changes preserve the viewport, including
  mixed batches. An explicit empty operation list confirms a canonical
  no-op; older Backgrounds that omit the field keep their sync behavior."
  [structural? generated? operation-types]
  (cond
    (= [] operation-types)
    nil

    (some token-operation-types operation-types)
    {:recenter? false}

    ;; A board dragged on a shared canvas reorders its business flow; the
    ;; canvas layout moves every board to its new slot.
    (some #{"put-canvases"} operation-types)
    {:recenter? false}

    (and structural? generated?)
    {}

    (and generated? (some #{"put-component-set"} operation-types))
    {:recenter? false}))

(defn save-changes
  "The changes of a Penpot save, oldest first. Penpot sends them grouped
  per commit in `:changes-with-metadata`, so that a server can reject one
  commit; a Package writes the whole save at once."
  [{:keys [changes changes-with-metadata]}]
  (if (some? changes-with-metadata)
    (into [] (mapcat :changes) changes-with-metadata)
    changes))

(defn- serialize-token-library
  "Flatten Penpot's ordered set and theme trees for the local JSON bridge."
  [change]
  (if (= :set-tokens-lib (:type change))
    (update change :tokens-lib
            (fn [lib]
              (when lib
                {:sets (mapv (fn [token-set]
                               (update (datafy token-set) :tokens (comp vec vals)))
                             (ctob/get-sets lib))
                 :themes (vec (ctob/get-themes lib))})))
    change))

(defn- writable-changes
  [state changes]
  (->> changes
       (into [] (comp (remove #(true? (::dps/derived-layout (meta %))))
                      (remove no-op-change?)
                      (remove (partial decoration-change? state))))
       (with-layout-offsets state)))

(defn- prefix-boundaries
  "Never split a user action, even when a group spans intervening commits."
  [commits]
  (let [groups (mapv (comp :undo-group meta) commits)
        starts (reduce-kv (fn [m i group]
                            (if (and group (not (contains? m group)))
                              (assoc m group i)
                              m))
                          {} groups)]
    (loop [i (count groups) limit (count groups) result []]
      (if (zero? i)
        result
        (let [j     (dec i)
              limit (min limit (get starts (nth groups j) j))]
          (recur j limit (cond-> result (= limit j) (conj j))))))))

(defn- save-local-batch
  "Try the whole batch first. Only a definitive validation refusal permits
  retrying a shorter prefix on the same revision. The native save queue
  rolls back the rejected suffix and any pending edits that depend on it."
  [file-id commit-id commits changes state]
  (let [revision (:revision @workspace-state)
        send     (fn [id items]
                   (post-json "/v1/penpot/commit"
                              {:baseRevision revision
                               :changes (mapv serialize-token-library items)
                               :commitId id}))]
    (letfn [(attempt [items n remaining cause]
              (let [id (if cause (str commit-id "-" n) (str commit-id))]
                (-> (if (seq items)
                      (send id items)
                      (js/Promise.resolve {:revision revision :operationTypes []}))
                    (.then (fn [response]
                             (cond-> (assoc response ::accepted items)
                               cause
                               (assoc :rejected {:commit-ids (mapv :commit-id (subvec commits n))
                                                 :reason (rejection-reason cause)
                                                 :error (select-keys (ex-data cause) [:code :type])}))))
                    (.catch (fn [error]
                              (if (and (rejected-commit? error)
                                       (= file-id (:file-id @workspace-state))
                                       (seq remaining))
                                (let [k (first remaining)]
                                  (attempt (writable-changes state (mapcat :changes (subvec commits 0 k)))
                                           k (next remaining) error))
                                (throw error)))))))]
      (attempt changes (count commits)
               (when (and (seq commits) (every? :commit-id commits))
                 (prefix-boundaries commits))
               nil))))

(defn commit-workspace
  [{:keys [commit-id revn changes-with-metadata] :as params}]
  (let [state @st/state]
    (if-let [changes (not-empty (writable-changes state (save-changes params)))]
      (let [{:keys [file-id]} @workspace-state
            commits (vec changes-with-metadata)]
        (->> (serialized-write #(save-local-batch file-id commit-id commits changes state))
             (rx/from)
             (rx/map #(save-acknowledgement % revn))
             ;; 切换文件后到达的旧响应不能污染新文件的修订状态。
             (rx/tap (fn [{accepted ::accepted :as response}]
                       (when (= file-id (:file-id @workspace-state))
                         (swap! local-media #(reduce disj % (referenced-local-media accepted)))
                         (update-revision! response)
                         ;; Structural edits resync generated pages; component
                         ;; properties refresh their labels. Token edits resync
                         ;; bound content on screen pages too (DSE-R11/R26).
                         (when-let [options (reprojection-options
                                             (some #(contains? structural-change-types (name (or (:type %) %))) accepted)
                                             (generated-page-open?)
                                             (:operationTypes response))]
                           (st/async-emit! (reproject-generated-page options)))
                         ;; A name the edit repeated was numbered ("Card 2"):
                         ;; show the stored name and say so.
                         (when-let [renamed (seq (:renamed response))]
                           (st/async-emit!
                            (reproject-generated-page {:recenter? false})
                            (ntf/show
                             {:content (tr "smallpen.save.renamed"
                                           (str/join ", " (map (fn [{:keys [requested to]}] (str requested " → " to)) renamed)))
                              :level :info
                              :timeout 6000
                              :type :toast}))))))
             (rx/mapcat (fn [response]
                          (let [ack (dissoc response ::accepted)]
                            (if (and (:rejected ack) (= file-id (:file-id @workspace-state)))
                              (->> (remove-orphan-media changes)
                                   (rx/map (constantly ack)))
                              (rx/of ack)))))
             ;; Legacy callers without commit IDs cannot use grouped rollback.
             (rx/catch (fn [cause]
                         (if (and (rejected-commit? cause)
                                  (= file-id (:file-id @workspace-state)))
                           (->> (remove-orphan-media changes)
                                (rx/map (fn [_]
                                          (st/async-emit! (drop-rejected-commit cause))
                                          {:revision (:revision @workspace-state)
                                           :revn (or revn 0)})))
                           (rx/throw cause))))))
      (rx/of {:revision (:revision @workspace-state)
              :revn (or revn 0)}))))

(defn- freeze-for-external-reconciliation
  []
  (ptk/reify ::freeze-for-external-reconciliation
    ptk/UpdateEvent
    (update [_ state]
      (-> state
          (assoc-in [:permissions :can-edit] false)
          (assoc-in [:workspace-global
                     :persist-pending-while-read-only?]
                    true)))))

(defn- finish-external-reconciliation
  []
  (ptk/reify ::finish-external-reconciliation
    ptk/EffectEvent
    (effect [_ _ _]
      (.reload js/location))))

(defn- external-reconciliation-timeout
  []
  (ptk/reify ::external-reconciliation-timeout
    ptk/EffectEvent
    (effect [_ _ _]
      (reset! external-reconciliation? false)
      (js/alert (tr "smallpen.external.merge-failed")))))

(defn- persist-before-external-reload
  []
  (ptk/reify ::persist-before-external-reload
    ptk/WatchEvent
    (watch [_ _ _]
      (rx/concat
       (rx/of ::dps/force-persist)
       (->> (dps/wait-persisted 10000)
            (rx/map (fn [_] (finish-external-reconciliation)))
            (rx/if-empty (external-reconciliation-timeout)))))))

(defn- begin-external-reconciliation!
  "Start reconciling with a Package revision written outside this workspace.
  The known revision stays the one local edits were made against: pending
  edits flush with that baseRevision, so the Background rejects a stale one
  (409) instead of writing it over the external change, and the rejection
  reaches the alert in `external-reconciliation-timeout`. The new revision
  is adopted only by the reload, from a fresh snapshot. False when a
  reconciliation is already running."
  []
  (when (compare-and-set! external-reconciliation? false true)
    (reset! workspace-promise nil)
    true))

(defn- reconcile-external-change!
  []
  (when (begin-external-reconciliation!)
    (st/emit! (freeze-for-external-reconciliation)
              (dwc/set-workspace-read-only true)
              (persist-before-external-reload))))

(defn- note-history-cleared!
  "The Background dropped its local Undo/Redo with an external revision:
  every entry targets content that no longer exists. Penpot's stack is
  cleared too. When it offered anything, the notice is staged in
  sessionStorage so it survives the reconciliation reload; the Background
  history may come from an earlier window this one never showed."
  [session-id]
  (when (seq (get-in @st/state [:workspace-undo :items]))
    (some-> (session-storage) (.setItem history-cleared-key session-id)))
  (st/emit! dwu/reinitialize-undo))

(defn- foreign-write?
  "Resolves true when a write announced with `revision` came from another
  window on the same Package session. This window's own writes are
  announced the same way, sometimes before their response arrives, so the
  answer waits for the writes in flight to settle."
  [revision]
  (.then @write-queue
         (fn [_]
           (not (or (= revision (:revision @workspace-state))
                    (some #{revision} @own-revisions))))))

(defn- handle-event!
  [message]
  (let [type       (unchecked-get message "type")
        session-id (unchecked-get message "sessionId")
        current?   (= session-id (:package-session-id @workspace-state))]
    (case type
      "external-revision"
      (when current?
        (when (true? (unchecked-get message "historyCleared"))
          (note-history-cleared! session-id))
        (reconcile-external-change!))
      "external-recovered"
      (when current?
        (reconcile-external-change!))
      ("package-committed" "package-undone" "package-redone")
      (when current?
        (.then (foreign-write? (unchecked-get message "revision"))
               #(when % (reconcile-external-change!))))
      "package-dependency-changed"
      (when current?
        (reconcile-external-change!))
      "invalid-external-state"
      (when current?
        (swap! workspace-state assoc
               :package-status
               (-> (:package-status @workspace-state)
                   (assoc :readOnly true)
                   (assoc :state "repair")
                   (assoc :error
                          (js->clj (unchecked-get message "error")
                                   :keywordize-keys true))))
        ;; The backend keeps serving the last valid projection; stay
        ;; on it read-only instead of reloading into a repair loop.
        (st/emit! (dwc/set-workspace-read-only true))
        (st/emit!
         (ntf/show
          {:content (tr "smallpen.external.invalid-package")
           :level :error
           :timeout 30000
           :type :toast}))
        (js/console.error "SmallPen package is invalid; keeping the last valid workspace read-only"))
      nil)))

(defn start-events!
  []
  (some-> @event-source (.close))
  (let [source (js/EventSource. (endpoint "/v1/events"))]
    (set! (.-onmessage source)
          (fn [event]
            (handle-event! (js/JSON.parse (.-data event)))))
    (reset! event-source source)))

(defn reload-after-external-write!
  "The Background wrote a new revision on our behalf outside Penpot's own
  persistence (for example a token import). Reconcile exactly like an
  external change: pending edits keep their original baseRevision, so a
  stale one is rejected instead of overwriting the write, and the reload
  picks up the new revision."
  []
  (reset! workspace-promise nil)
  (reconcile-external-change!))

(defn persist-pending-edits!
  "Flush queued local edits. Resolves once they are saved; rejects when they
  cannot be, so a caller never builds on a revision that is about to move."
  []
  (js/Promise.
   (fn [resolve reject]
     (st/emit! ::dps/force-persist)
     (->> (dps/wait-persisted-or-error 15000)
          (rx/take 1)
          (rx/subs! resolve reject #(resolve nil))))))
