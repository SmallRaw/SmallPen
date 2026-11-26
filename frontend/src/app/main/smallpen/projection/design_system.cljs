;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.design-system
  (:require
   [app.common.i18n :refer [tr]]
   [app.common.types.page :as ctp]
   [app.common.types.shape :as cts]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [component-index
                                                lookup
                                                parent-index
                                                presentation-root-ids
                                                runtime-id
                                                screen-plugin-data
                                                subtree-nodes]]
   [app.main.smallpen.projection.components :refer [project-variant-shapes]]
   [app.main.smallpen.projection.geometry :refer [absolute-origins
                                                  geometry-origin
                                                  root-origin
                                                  shift-origins
                                                  with-layout-offset]]
   [app.main.smallpen.projection.shapes :refer [project-node]]
   [app.main.smallpen.projection.styles :refer [board-text-metrics
                                                project-text-content]]))

(defn- screen-presentation
  "Resolve one screen presentation from the snapshot entries."
  [snapshot screen-id presentation-id]
  (->> (get-in snapshot [:manifest :entries :screens])
       (map #(lookup (:entries snapshot) %))
       (some (fn [screen]
               (when (= (:id screen) screen-id)
                 (some (fn [presentation]
                         (when (= (:id presentation) presentation-id)
                           presentation))
                       (:presentations screen)))))))

(defn- design-system-ref-data
  "Source identity of a generated design-system shape, stored in its
  plugin-data as JSON. The change adapter maps native edits back to the
  source (token Cell / component definition); decorations carry no target."
  [ref]
  (js/JSON.stringify (clj->js ref)))

(defn- design-system-refs
  "Backend-computed source identities for the generated page (DSE-004, the
  single source of truth shared with the write-back adapter). Nil when the
  serving backend predates designSystemRefs."
  [snapshot]
  ;; js->clj :keywordize-keys keeps the camelCase JSON key.
  (get-in snapshot [:runtime :designSystemRefs]))

(declare board-text)

(defn- mark-design-system-source
  "Tag a projected tree shape with the source identity of its component
  definition node (informational: the write path resolves through runtime
  ids)."
  [shape ref]
  (update-in shape [:plugin-data :smallpen]
             (fn [base]
               (merge (or base {})
                      {"design-system" "source"
                       "design-system-kind" "component-definition"
                       "design-system-ref" (design-system-ref-data ref)}))))

(defn- project-located-tree
  "Board copy of a located component's main tree (DSE-R11). Shape ids are the
  SAME runtime ids as the source screen nodes, so native edits on the copy
  resolve to that very node through the backend's reverseDesignSystem map —
  no second id space and no duplicated source. The tree origin lands exactly
  on (offset-x offset-y); shapes are built at their final coordinates."
  [snapshot components {:keys [component-id screen-id presentation-id
                               main-node-id]}]
  (let [presentation (screen-presentation snapshot screen-id presentation-id)
        nodes      (:nodes presentation)
        tree       (subtree-nodes nodes main-node-id)
        parents    (parent-index tree)
        node-path  [:nodes screen-id presentation-id]
        base-origins (absolute-origins tree [main-node-id])
        [root-x root-y] (root-origin base-origins tree main-node-id)
        ;; Where the source screen itself draws the main node: the subtree
        ;; origins above leave out the ancestors' placement.
        [source-x source-y] (root-origin (absolute-origins nodes (presentation-root-ids presentation))
                                         nodes
                                         main-node-id)
        cmp-id     (runtime-id snapshot :components component-id)
        file-id    (-> snapshot :runtime :file uuid/parse)]
    (fn [offset-x offset-y]
      (let [origins     (shift-origins base-origins
                                       (- offset-x root-x)
                                       (- offset-y root-y))
            plugin-data (with-layout-offset
                          #(screen-plugin-data screen-id presentation-id %)
                          (- offset-x source-x)
                          (- offset-y source-y))]
        (->> (vals tree)
             (map (fn [node]
                    (cond->
                     (project-node snapshot
                                   components
                                   node-path
                                   plugin-data
                                   origins
                                   tree
                                   parents
                                   #{main-node-id}
                                   node)
                      (= (:id node) main-node-id)
                      (assoc :component-id cmp-id
                             :component-file file-id
                             :component-root true
                             :main-instance true))))
             (vec))))))

(defn- project-family-tree
  "Builder (fn [x y] -> shapes) for one component family entry's native tree.
  Variant families reuse the componentNodes projection (the same shapes the
  Components page carries); located families project the source screen
  subtree."
  [snapshot components placements {:keys [kind componentSetId componentId
                                          variantId screenId presentationId
                                          mainNodeId nodeCount]}]
  (case kind
    "variant"
    (let [{:keys [component-set] :as placement}
          (some (fn [{:keys [component-id variant] :as candidate}]
                  (when (and (= componentSetId component-id)
                             (= variantId (:id variant)))
                    candidate))
                placements)
          build (when placement
                  (let [offsets (fn [x y]
                                  (assoc placement :offset-x x :offset-y y))]
                    (fn [x y]
                      (->> (project-variant-shapes snapshot
                                                   components
                                                   (offsets x y))
                           (vals)
                           (vec)))))]
      (when build
        {:root-id (some (fn [{:keys [component-id variant]}]
                          (when (and (= componentSetId component-id)
                                     (= variantId (:id variant)))
                            (runtime-id snapshot
                                        :componentNodes
                                        component-id
                                        (:id variant)
                                        (:rootId variant))))
                        placements)
         :build build
         :ref {:kind "component-definition"
               :componentSetId componentSetId
               :ownerPackageId (-> snapshot :manifest :packageId)
               :sourceNodeId (-> placement :variant :rootId)
               :variantId variantId}}))

    "located"
    (let [build (when (and componentId screenId presentationId mainNodeId
                           (pos? (or nodeCount 0)))
                  (project-located-tree snapshot
                                        components
                                        {:component-id componentId
                                         :screen-id screenId
                                         :presentation-id presentationId
                                         :main-node-id mainNodeId}))]
      (when build
        {:root-id (runtime-id snapshot :nodes screenId presentationId mainNodeId)
         :build build
         :ref {:kind "component-definition"
               :componentId componentId
               :ownerPackageId (-> snapshot :manifest :packageId)
               :screenId screenId
               :sourceNodeId mainNodeId}}))

    nil))

(defn- board-text
  "Decoration text shape built at its final position. The LAYER name is
  prefixed so caption rows never collide with the component roots they
  introduce. grow-type stays :fixed with a conservative pre-measured width:
  auto-width texts make the renderer fire measure/resize follow-ups that
  pollute the user's undo history on generated pages (DSE-R11)."
  [snapshot id text x y {:keys [size opacity plain-name? weight]
                         :or {size 14 opacity 1 plain-name? false}}]
  (let [{:keys [width height]} (board-text-metrics text size)]
    (cts/setup-shape
     {:id id
      :type :text
      :name (if plain-name? text (str "Label · " text))
      :x x :y y
      :width width
      :height height
      :grow-type :fixed
      :parent-id uuid/zero
      :content
      (project-text-content
       snapshot
       text
       [{:color "#111827" :type "solid"}]
       {:fontFamily "Inter"
        :fontId "gfont-inter"
        :fontSize size
        :fontVariantId "regular"
        :fontWeight (or weight (if (= size 20) 600 400))}
       nil)
      :opacity opacity
      :plugin-data
      {:smallpen {"design-system" "decoration"}}})))

(defn- decoration-id
  "Fresh id for a generated label (a sample that cannot be drawn). Labels
  are rebuilt on every re-projection and are never canonical."
  []
  (uuid/next))

(defn- component-sample-shapes
  [snapshot components family x y]
  (let [set-key         (keyword (:componentSetId family))
        variant-key     (keyword (:variantId family))
        sample-snapshot (cond-> (assoc-in snapshot [:runtime :componentNodes set-key variant-key]
                                          (:runtimeNodes family))
                          ;; A Foundation set shown on a Product's page has no
                          ;; component in this file; the sample drops it anyway.
                          (nil? (get-in snapshot [:runtime :variants set-key variant-key]))
                          (assoc-in [:runtime :variants set-key variant-key] (str (uuid/next))))]
    (if (:error family)
      [(board-text snapshot (decoration-id) (:error family) x y {:size 14})]
      (let [node-ids (into {}
                           (map (fn [[id runtime-id]] [(uuid/parse runtime-id) (name id)]))
                           (:runtimeNodes family))]
        (map (fn [shape]
               (let [node-id (get node-ids (:id shape))
                     ref     (lookup (:sources family) node-id)]
                 (mark-design-system-source
                  (dissoc shape :component-id :component-file :component-root :main-instance :shape-ref)
                  (assoc ref :kind "component-definition" :sourceNodeId (:nodeId ref)))))
             (vals (project-variant-shapes
                    sample-snapshot components
                    {:component-id (:componentSetId family)
                     :variant {:id (:variantId family) :rootId (:rootId family) :nodes (:nodes family)}
                     :offset-x x :offset-y y})))))))

(defn- adopt-and-build-board
  "Shared tail of the generated page projection: adopt top-level shapes by
  the board frame (descendants keep their internal parent chain), derive the
  board extent and assemble the page object (DSE-003/DSE-R08)."
  [snapshot page-id board all-shapes board-name]
  (let [child-parents (into {}
                            (mapcat (fn [shape]
                                      (map (fn [child-id]
                                             [child-id (:id shape)])
                                           (:shapes shape))))
                            all-shapes)
        shapes-by-id  (into {} (map (juxt :id identity)) all-shapes)
        adopted       (mapv (fn [shape]
                              (if-let [parent-id (get child-parents (:id shape))]
                                (let [parent (get shapes-by-id parent-id)]
                                  (cond-> (assoc shape :parent-id parent-id)
                                    (= uuid/zero (:frame-id shape))
                                    (assoc :frame-id (if (= :frame (:type parent))
                                                       parent-id
                                                       board))))
                                (if (= uuid/zero (:parent-id shape))
                                  (assoc shape :parent-id board :frame-id board)
                                  shape)))
                            all-shapes)
        board-extent  (reduce (fn [[w h] shape]
                                [(max w (+ (:x shape) (or (:width shape) 0)))
                                 (max h (+ (:y shape) (or (:height shape) 0)))])
                              [0 0]
                              adopted)
        board-shape   (cts/setup-shape
                       {:id board
                        :type :frame
                        :name board-name
                        :x 0 :y 0
                        :width (max (+ (first board-extent) 40) 480)
                        :height (max (+ (second board-extent) 40) 240)
                        :parent-id uuid/zero
                        :fills [{:fill-color "#eef1f5" :fill-opacity 1}]
                        :shapes (into []
                                      (comp (filter #(= board (:parent-id %)))
                                            (map :id))
                                      adopted)
                        :plugin-data
                        {:smallpen {"design-system" "decoration"}}})
        objects       (into {board board-shape}
                            (map (fn [shape] [(:id shape) shape]))
                            adopted)]
    (-> (ctp/make-empty-page {:id page-id :name board-name})
        (assoc :objects
               (assoc objects uuid/zero
                      (-> (get-in ctp/empty-page-data [:objects uuid/zero])
                          (assoc :shapes [board]))))
        (assoc :plugin-data {:smallpen {"design-system-page" true}}))))

(defn- design-system-tree
  "The generated Design System page as one node tree, laid out by SmallPen
  core (design-system-page.mjs) and drawn identically by the CLI renderer.
  Nil when the serving backend predates it."
  [snapshot]
  (get-in snapshot [:runtime :designSystemTree]))

(defn- design-system-plugin-data
  "Write target of one page node: a token specimen maps to its Token Cell
  through refs.specimens; every other node is a decoration."
  [refs node]
  (let [{:keys [role specimen]} (:designSystem node)
        ref (when (= "token-cell" role)
              (lookup (:specimens refs) specimen))]
    (if ref
      {:smallpen {"design-system" "source"
                  "design-system-kind" "token-cell"
                  "design-system-ref" (design-system-ref-data ref)}}
      {:smallpen {"design-system" "decoration"}})))

(defn- design-system-tree-shapes
  "Penpot shapes for the page tree below its root. Sample and located
  placeholders become the component's own shapes at their spot."
  [snapshot placements refs {:keys [nodes rootId runtimeIds]}]
  (let [snapshot   (assoc-in snapshot [:runtime :designSystemNodes] runtimeIds)
        components (component-index snapshot)
        parents    (parent-index nodes)
        origins    (absolute-origins nodes [rootId])
        position   (fn [node]
                     (geometry-origin (lookup origins (:id node))
                                      (or (:width node) 0)
                                      (or (:height node) 0)))
        plugin-data (fn [id] (design-system-plugin-data refs (lookup nodes id)))
        ;; Layer order is the tree's: the board lists its shapes in the order
        ;; they come, bottom to top, so card shells stay under their content.
        ordered    (letfn [(walk [id]
                             (when-let [node (lookup nodes id)]
                               (cons node (mapcat walk (:children node)))))]
                     (mapcat walk (:children (lookup nodes rootId))))]
    (into []
          (mapcat
           (fn [node]
             (let [{:keys [role sample family]} (:designSystem node)]
               (cond
                 (= "component-sample" role)
                 (if-let [item (nth (:componentSamples refs) sample nil)]
                   (let [[x y] (position node)]
                     (component-sample-shapes snapshot components item x y))
                   [])

                 (= "located-family" role)
                 (if-let [{:keys [build ref]} (some->> (nth (:families refs) family nil)
                                                       (project-family-tree snapshot components placements))]
                   (let [[x y] (position node)]
                     (map #(mark-design-system-source % ref) (build x y)))
                   [])

                 :else
                 [(project-node snapshot components [:designSystemNodes] plugin-data
                                origins nodes parents #{rootId} node)]))))
          ordered)))

(defn project-design-system-page
  "Generated Design System page inside the normal workspace projection
  (DSE-003): every Token Cell and representative component samples. The
  page exists only in the projection and is never written back to the
  Package; decorations carry no write target."
  [snapshot placements]
  (when (some? (get-in snapshot [:runtime :designSystemPage]))
    (let [page-id (uuid/parse (get-in snapshot [:runtime :designSystemPage]))
          board   (runtime-id snapshot :designSystem :board)
          refs    (or (design-system-refs snapshot) {})
          tree    (design-system-tree snapshot)
          shapes  (if tree
                    (design-system-tree-shapes snapshot placements refs tree)
                    [])]
      ;; Preview selection changes only the generated page, never its sources.
      (adopt-and-build-board snapshot page-id board shapes
                             (tr "smallpen.design-system")))))
