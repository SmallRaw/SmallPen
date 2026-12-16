;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.shapes
  (:require
   [app.common.geom.matrix :as gmt]
   [app.common.geom.point :as gpt]
   [app.common.types.page :as ctp]
   [app.common.types.path :as path]
   [app.common.types.shape :as cts]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [component-index
                                                lookup
                                                node-runtime-id
                                                parent-index
                                                referenced-asset
                                                runtime-id
                                                subtree-nodes]]
   [app.main.smallpen.projection.geometry :refer [absolute-origins
                                                  child-geometry
                                                  geometry-origin
                                                  linear-part
                                                  origin-geometry
                                                  project-path-geometry
                                                  translation-only?]]
   [app.main.smallpen.projection.styles :refer [project-fills
                                                project-media-reference
                                                project-shadow
                                                project-strokes
                                                project-text-content]]))

(defn- node-type
  [value]
  (case value
    "COMPONENT" :frame
    "ELLIPSE" :circle
    "FRAME" :frame
    "GROUP" :group
    "IMAGE" :image
    "INSTANCE" :frame
    "PATH" :path
    "RECTANGLE" :rect
    "TEXT" :text
    (throw (ex-info "unsupported SmallPen node type"
                    {:type :validation
                     :code :unsupported-smallpen-node-type
                     :node-type value}))))

(defn- project-corner-radius
  [value]
  (cond
    (number? value)
    [value value value value]

    (and (vector? value)
         (= 4 (count value))
         (every? number? value))
    value

    :else
    (throw (ex-info "unsupported SmallPen corner radius"
                    {:type :validation
                     :code :unsupported-smallpen-corner-radius
                     :corner-radius value}))))

(def ^:private frame-node-types
  "Node types Penpot draws as boards: a component main and a copy too."
  #{"FRAME" "COMPONENT" "INSTANCE"})

(defn- nearest-frame-id
  [snapshot node-path nodes parents node-id]
  (loop [parent-id (get parents node-id)]
    (if parent-id
      (let [parent (lookup nodes parent-id)]
        (if (contains? frame-node-types (:type parent))
          (node-runtime-id snapshot node-path parent-id)
          (recur (get parents parent-id))))
      uuid/zero)))

(defn- component-reference
  [snapshot component-id component-variant-id]
  (let [{:keys [asset-id file-id owner]}
        (referenced-asset snapshot component-id)]
    {:component-id
     (if component-variant-id
       (runtime-id owner :variants asset-id component-variant-id)
       (runtime-id owner :components asset-id))
     :file-id file-id
     :owner owner
     :stable-id asset-id
     :variant-id component-variant-id}))

(defn- component-source-runtime-id
  [snapshot components component-id component-variant-id source-node-id]
  (let [{:keys [owner stable-id variant-id]}
        (component-reference snapshot component-id component-variant-id)]
    (if variant-id
      (runtime-id owner :componentNodes stable-id variant-id source-node-id)
      (let [owner-components (if (identical? owner snapshot)
                               components
                               (component-index owner))
            {:keys [presentationId screenId]}
            (lookup owner-components stable-id)]
        (runtime-id owner :nodes screenId presentationId source-node-id)))))

(def ^:private typography-override-attrs
  "Text style field names -> the text attrs a typography Token sets."
  {"fontFamily"    :font-family
   "fontSize"      :font-size
   "fontWeight"    :font-weight
   "letterSpacing" :letter-spacing
   "lineHeight"    :line-height})

(defn- project-prototype-interaction
  [interaction]
  (cond-> interaction
    (some? (:event-type interaction))
    (update :event-type keyword)

    (some? (:action-type interaction))
    (update :action-type keyword)

    (some? (:overlay-pos-type interaction))
    (update :overlay-pos-type keyword)

    (some? (:destination interaction))
    (update :destination uuid/parse)

    (seq (:outcomes interaction))
    (update :outcomes (fn [items] (mapv #(update % :destination uuid/parse) items)))

    (some? (:position-relative-to interaction))
    (update :position-relative-to uuid/parse)

    (some? (:overlay-position interaction))
    (update :overlay-position
            (fn [{:keys [x y]}]
              (gpt/point x y)))

    (some? (:animation interaction))
    (update :animation
            (fn [animation]
              (cond-> animation
                (some? (:animation-type animation))
                (update :animation-type keyword)

                (some? (:easing animation))
                (update :easing keyword)

                (some? (:direction animation))
                (update :direction keyword)

                (some? (:way animation))
                (update :way keyword))))))

(defn- project-grid-track
  "A Package grid track {type, value} as a Penpot track."
  [{:keys [type value]}]
  (cond-> {:type (keyword type)}
    (some? value) (assoc :value value)))

(defn- project-grid-cells
  "Package grid cells name their children by node id; Penpot cells by
  shape id, keyed by cell id."
  [snapshot node-path cells]
  (into {}
        (map (fn [[cell-key {:keys [id row column row-span column-span position
                                    align-self justify-self area-name shapes]}]]
               (let [cell-id (uuid/parse (or id (name cell-key)))]
                 [cell-id
                  (cond-> {:id cell-id
                           :row row
                           :column column
                           :row-span (or row-span 1)
                           :column-span (or column-span 1)
                           :position (keyword (or position "auto"))
                           :align-self (keyword (or align-self "auto"))
                           :justify-self (keyword (or justify-self "auto"))
                           :shapes (mapv #(node-runtime-id snapshot node-path %) shapes)}
                    (some? area-name) (assoc :area-name area-name))])))
        cells))

(defn- project-blur
  [blur]
  (-> blur
      (update :type keyword)
      (update :id #(uuid/parse* (str %)))))

(defn- project-guide-grid
  [grid]
  (cond-> (update grid :type keyword)
    (get-in grid [:params :type])
    (update-in [:params :type] keyword)))

(defn- setup-projected-shape
  "Penpot initializes proportions by shape type. Explicit package settings win."
  [props]
  (cond-> (cts/setup-shape props)
    (some? (:proportion-lock props))
    (assoc :proportion-lock (:proportion-lock props))

    (some? (:proportion props))
    (assoc :proportion (:proportion props))))

(defn project-node
  [snapshot components node-path plugin-data-fn origins nodes parents root-ids node]
  (let [{:keys [appliedTokens penpotAppliedTokens backgroundBlur blend-mode blur bool-type children componentId
                componentVariantId content
                cornerRadius exports fills fixed-scroll growType
                grids height hide-fill-on-export hide-in-viewer id interactions
                layout layout-align-content layout-align-items
                layout-flex-dir layout-gap layout-gap-type layout-item-absolute
                layout-grid-dir layout-grid-rows layout-grid-columns layout-grid-cells
                layout-justify-items
                layout-item-align-self layout-item-h-sizing layout-item-margin
                layout-item-margin-type layout-item-max-h layout-item-max-w
                layout-item-min-h layout-item-min-w layout-item-v-sizing
                layout-item-z-index layout-justify-content layout-padding
                layout-padding-type layout-wrap-type locked masked-group mediaRef name opacity
                pathData proportionLock shadow sourceNodeId
                show-content strokes text textBlocks textStyle touched type
                typography-overrides visible width constraints-h constraints-v]} node
        shape-id    (node-runtime-id snapshot node-path id)
        component-context
        (or (when componentId
              {:component-id componentId
               :variant-id componentVariantId})
            (loop [ancestor-id (get parents id)]
              (when ancestor-id
                (let [ancestor (lookup nodes ancestor-id)]
                  (if (= "INSTANCE" (:type ancestor))
                    {:component-id (:componentId ancestor)
                     :variant-id (:componentVariantId ancestor)}
                    (recur (get parents ancestor-id)))))))
        component-id (:component-id component-context)
        component-variant-id (:variant-id component-context)
        component-target (when component-id
                           (component-reference snapshot
                                                component-id
                                                component-variant-id))
        root?       (contains? root-ids id)
        parent-id   (if root?
                      uuid/zero
                      (node-runtime-id snapshot node-path (get parents id)))
        frame-id    (if root?
                      uuid/zero
                      (nearest-frame-id snapshot node-path nodes parents id))
        corner-radii (when (some? cornerRadius)
                       (project-corner-radius cornerRadius))
        geometry    (or (lookup origins id)
                        (child-geometry (origin-geometry 0 0) node))
        matrix      (:matrix geometry)
        turned?     (not (translation-only? matrix))
        transform   (when turned? (linear-part matrix))
        [abs-x abs-y] (geometry-origin geometry (or width 0) (or height 0))
        ;; The Background computes the applied Tokens from the bindings with
        ;; core's one table (token-attributes.mjs); the App translates none.
        applied-tokens (into {}
                             (map (fn [[attribute token-name]]
                                    [(keyword attribute) token-name]))
                             (or penpotAppliedTokens appliedTokens))]
    (setup-projected-shape
     (cond->
      {:id shape-id
       :name name
       :type (if bool-type :bool (node-type type))
       :x abs-x
       :y abs-y
       :width width
       :height height
       :interactions (mapv project-prototype-interaction interactions)
       :parent-id parent-id
       :frame-id frame-id
       :plugin-data (plugin-data-fn id)}
       bool-type
       (assoc :bool-type (keyword bool-type))

       (seq children)
       (assoc :shapes (mapv #(node-runtime-id snapshot node-path %) children))

       (and (not= type "TEXT") (seq fills))
       (assoc :fills (project-fills snapshot fills))

       ;; No fills means no paint, as the Package renderer draws it; Penpot
       ;; would otherwise give boards a white and shapes a grey default.
       ;; Only a screen's root board keeps Penpot's (and the renderer's)
       ;; white; Instances and variant or Component roots never do.
       (and (empty? fills)
            (not (and root? (= type "FRAME") (= :nodes (first node-path))))
            (contains? #{"COMPONENT" "ELLIPSE" "FRAME" "INSTANCE" "RECTANGLE"} type))
       (assoc :fills [])

       (= type "TEXT")
       (assoc :content (project-text-content snapshot
                                             text
                                             fills
                                             textStyle
                                             textBlocks)
              :grow-type (keyword (or growType "fixed")))

       (= type "IMAGE")
       (assoc :metadata (dissoc (project-media-reference snapshot mediaRef)
                                :keep-aspect-ratio
                                :name))

       (seq strokes)
       (assoc :strokes (project-strokes snapshot strokes))

       (some? backgroundBlur)
       (assoc :background-blur (project-blur backgroundBlur))

       (some? blur)
       (assoc :blur (project-blur blur))

       (some? shadow)
       (assoc :shadow (project-shadow shadow))

       (some? blend-mode)
       (assoc :blend-mode (keyword blend-mode))

       (seq (:token-values node))
       (assoc :token-values (:token-values node))

       (some? grids)
       (assoc :grids (mapv project-guide-grid grids))

       (some? hide-fill-on-export)
       (assoc :hide-fill-on-export hide-fill-on-export)

       (some? hide-in-viewer)
       (assoc :hide-in-viewer hide-in-viewer)

       ;; Like a board drawn inside a board in Penpot, a nested board is
       ;; not a View mode screen unless the Package says it is.
       (and (nil? hide-in-viewer) (not root?) (= :frame (node-type type)))
       (assoc :hide-in-viewer true)

       (some? masked-group)
       (assoc :masked-group masked-group)

       (some? show-content)
       (assoc :show-content show-content)

       (some? layout)
       (assoc :layout (keyword layout))

       (some? layout-flex-dir)
       (assoc :layout-flex-dir (keyword layout-flex-dir))

       (some? layout-gap-type)
       (assoc :layout-gap-type (keyword layout-gap-type))

       (some? layout-gap)
       (assoc :layout-gap layout-gap)

       (some? layout-align-items)
       (assoc :layout-align-items (keyword layout-align-items))

       (some? layout-justify-content)
       (assoc :layout-justify-content (keyword layout-justify-content))

       (some? layout-align-content)
       (assoc :layout-align-content (keyword layout-align-content))

       (some? layout-grid-dir)
       (assoc :layout-grid-dir (keyword layout-grid-dir))

       (some? layout-justify-items)
       (assoc :layout-justify-items (keyword layout-justify-items))

       (some? layout-grid-rows)
       (assoc :layout-grid-rows (mapv project-grid-track layout-grid-rows))

       (some? layout-grid-columns)
       (assoc :layout-grid-columns (mapv project-grid-track layout-grid-columns))

       (some? layout-grid-cells)
       (assoc :layout-grid-cells
              (project-grid-cells snapshot node-path layout-grid-cells))

       (some? layout-wrap-type)
       (assoc :layout-wrap-type (keyword layout-wrap-type))

       (some? layout-padding-type)
       (assoc :layout-padding-type (keyword layout-padding-type))

       (some? layout-padding)
       (assoc :layout-padding layout-padding)

       (some? layout-item-margin)
       (assoc :layout-item-margin layout-item-margin)

       (some? layout-item-margin-type)
       (assoc :layout-item-margin-type (keyword layout-item-margin-type))

       (some? layout-item-h-sizing)
       (assoc :layout-item-h-sizing (keyword layout-item-h-sizing))

       (some? layout-item-v-sizing)
       (assoc :layout-item-v-sizing (keyword layout-item-v-sizing))

       (some? layout-item-max-h)
       (assoc :layout-item-max-h layout-item-max-h)

       (some? layout-item-min-h)
       (assoc :layout-item-min-h layout-item-min-h)

       (some? layout-item-max-w)
       (assoc :layout-item-max-w layout-item-max-w)

       (some? layout-item-min-w)
       (assoc :layout-item-min-w layout-item-min-w)

       (some? layout-item-align-self)
       (assoc :layout-item-align-self (keyword layout-item-align-self))

       (some? layout-item-absolute)
       (assoc :layout-item-absolute layout-item-absolute)

       (some? layout-item-z-index)
       (assoc :layout-item-z-index layout-item-z-index)

       (some? constraints-h)
       (assoc :constraints-h (if (string? constraints-h)
                               (keyword constraints-h)
                               constraints-h))

       (some? constraints-v)
       (assoc :constraints-v (if (string? constraints-v)
                               (keyword constraints-v)
                               constraints-v))

       (some? fixed-scroll)
       (assoc :fixed-scroll fixed-scroll)

       (some? exports)
       (assoc :exports (mapv #(update % :type keyword) exports))

       ;; A turned or mirrored node carries the composed linear transform;
       ;; setup-shape derives its points from selrect and transform.
       turned?
       (assoc :transform transform
              :transform-inverse (gmt/inverse transform))

       (not (zero? (:rotation geometry)))
       (assoc :rotation (:rotation geometry))

       (:flip-x geometry)
       (assoc :flip-x true)

       (:flip-y geometry)
       (assoc :flip-y true)

       ;; Canonical pathData is local to the node box, but Penpot path
       ;; content is page-absolute (setup-path derives the selrect from it
       ;; unless given). A stored `points` field is derived Penpot state
       ;; from older packages and never projected: the box corners always
       ;; follow the composed transform.
       (and (= type "PATH") (or (some? pathData) (some? content)))
       (merge (project-path-geometry (or pathData content) matrix))

       (and (= type "PATH") (some? pathData))
       (assoc :path-data pathData)

       (some? (:fillRule node))
       (assoc :svg-attrs {:fill-rule (:fillRule node)})

       (number? opacity)
       (assoc :opacity opacity)

       (some? corner-radii)
       (assoc :r1 (nth corner-radii 0)
              :r2 (nth corner-radii 1)
              :r3 (nth corner-radii 2)
              :r4 (nth corner-radii 3))

       (= false visible)
       (assoc :hidden true)

       (true? locked)
       (assoc :blocked true)

       (some? proportionLock)
       (assoc :proportion-lock proportionLock)

       (and (true? proportionLock) (not (zero? height)))
       (assoc :proportion (/ width height))

       (or (some? appliedTokens) (some? penpotAppliedTokens) (seq applied-tokens))
       (assoc :applied-tokens applied-tokens)

       ;; The fields this text sets itself; Token updates leave them alone.
       (seq typography-overrides)
       (assoc :typography-overrides
              (into #{} (keep typography-override-attrs) typography-overrides))

       ;; A Component Set variant root is also typed COMPONENT but carries no
       ;; componentId; its caller supplies the component wiring instead.
       (and (= type "COMPONENT") (some? component-id))
       (assoc :component-id (:component-id component-target)
              :component-file (:file-id component-target)
              :component-root true
              :main-instance true)

       (= type "INSTANCE")
       (assoc :component-id (:component-id component-target)
              :component-file (:file-id component-target)
              :component-root true
              :shape-ref (component-source-runtime-id snapshot
                                                      components
                                                      component-id
                                                      component-variant-id
                                                      sourceNodeId))

       (and (not= type "INSTANCE") (some? sourceNodeId))
       (assoc :shape-ref (component-source-runtime-id snapshot
                                                      components
                                                      component-id
                                                      component-variant-id
                                                      sourceNodeId))

       (some? touched)
       (assoc :touched (set (map keyword touched)))))))

(defn resolve-booleans
  "Build editable boolean geometry after all operands exist, innermost first."
  [objects]
  (letfn [(resolve-shape [objects id]
            (let [shape (get objects id)]
              (if (and (= :bool (:type shape)) (not (seq (:content shape))))
                (let [children (reduce resolve-shape objects (:shapes shape))]
                  (assoc children id (path/update-bool-shape shape children)))
                objects)))]
    (reduce resolve-shape objects (keys objects))))

(defn project-render-tree
  "Read-only shape tree for Node export, using the App's node projector.
  Resolved component geometry is retained; authoring references are unnecessary
  for rendering and are removed from this temporary tree."
  [snapshot nodes root-id node-ids]
  (let [snapshot (assoc-in snapshot [:runtime :renderNodes] node-ids)
        nodes (into {}
                    (map (fn [[key node]]
                           [key (cond-> (-> node
                                            (dissoc :componentId :componentVariantId :sourceNodeId)
                                            (update :children #(filterv (fn [id] (some? (lookup nodes id))) %)))
                                  (= "INSTANCE" (:type node)) (assoc :type "FRAME")
                                  (and (= root-id (:id node)) (= "FRAME" (:type node))
                                       (empty? (:fills node)))
                                  (assoc :fills [{:type "solid" :color "#ffffff"}]))]))
                    (subtree-nodes nodes root-id))
        root-node (lookup nodes root-id)
        origins (absolute-origins nodes [root-id] (- (or (:x root-node) 0))
                                  (- (or (:y root-node) 0)))
        parents (parent-index nodes)
        objects (into {}
                      (map (fn [[_ node]]
                             (let [shape (project-node snapshot {} [:renderNodes]
                                                       (constantly {}) origins nodes
                                                       parents #{root-id} node)]
                               [(:id shape) shape])))
                      nodes)
        root (node-runtime-id snapshot [:renderNodes] root-id)]
    {:root-id root
     :objects (assoc (resolve-booleans objects) uuid/zero
                     (assoc (get-in ctp/empty-page-data [:objects uuid/zero])
                            :shapes [root]))}))
