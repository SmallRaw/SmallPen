;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.components-page
  (:require
   [app.common.data :as d]
   [app.common.geom.rect :as grc]
   [app.common.i18n :refer [tr]]
   [app.common.types.page :as ctp]
   [app.common.types.shape :as cts]
   [app.common.types.variant :as ctv]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [component-entries
                                                lookup
                                                runtime-id]]
   [app.main.smallpen.projection.components :refer [component-set-full-name
                                                    grid-offsets
                                                    project-variant-shapes
                                                    variant-container?
                                                    variant-properties]]
   [app.main.smallpen.projection.pages :refer [presentation-page-name]]
   [app.main.smallpen.projection.styles :refer [board-text-metrics
                                                project-text-content]]
   [cuerdas.core :as str]))

(def ^:private variant-container-padding 30)

(def ^:private variant-container-gap 20)

;; With three or more axes the first axis groups the columns while that
;; keeps the table at most this many columns wide.
(def ^:private matrix-max-grouped-columns 12)

(def ^:private matrix-label-size 12)

(def ^:private matrix-header-height 24)

(def ^:private matrix-label-gap 12)

(def ^:private matrix-summary-height 28)

(def ^:private page-content-width 1600)

(def ^:private page-block-gap 80)

(def ^:private page-section-gap 120)

(declare flow-layout)

(defn- variant-value
  [axis variant]
  (str (or (lookup (:selection variant) (:id axis)) "")))

(defn- value-text
  [value]
  (if (str/blank? value) "—" value))

(defn- axis-values
  "The values of one axis the variants use: in domain order, then the values
  only variants know (one added in Penpot) in variant order."
  [axis variants]
  (let [used    (distinct (map (partial variant-value axis) variants))
        ordered (filter (set used) (distinct (map str (:domain axis))))]
    (vec (concat ordered (remove (set ordered) used)))))

(defn- variant-matrix
  "How the variants of a Component Set read as a table: the last axis gives
  the columns and the combinations of the other axes the rows. With three
  or more axes the first axis also groups the columns, one block per value
  side by side, unless that makes the table wider than
  `matrix-max-grouped-columns`; then it stays the outermost row axis. Rows
  and columns hold only combinations some variant has, in axis value order.
  Each key holds one value per axis of its side; cells are in variant order."
  [{:keys [axes variants]}]
  (let [axes       (vec axes)
        values     (mapv #(axis-values % variants) axes)
        last-index (dec (count axes))
        grouped?   (and (>= (count axes) 3)
                        (<= (* (count (first values)) (count (peek values)))
                            matrix-max-grouped-columns))
        column-ixs (cond
                     (neg? last-index) []
                     grouped?          [0 last-index]
                     :else             [last-index])
        row-ixs    (into [] (remove (set column-ixs)) (range (count axes)))
        key-of     (fn [ixs variant]
                     (mapv #(variant-value (nth axes %) variant) ixs))
        keys-of    (fn [ixs]
                     (->> variants
                          (map (partial key-of ixs))
                          (distinct)
                          (sort-by (fn [key]
                                     (mapv #(d/index-of (nth values %1) %2) ixs key)))
                          (vec)))
        columns    (keys-of column-ixs)
        rows       (keys-of row-ixs)]
    {:column-axes (mapv axes column-ixs)
     :row-axes    (mapv axes row-ixs)
     :columns     columns
     :rows        rows
     :cells       (mapv (fn [variant]
                          {:variant variant
                           :column (d/index-of columns (key-of column-ixs variant))
                           :row (d/index-of rows (key-of row-ixs variant))})
                        variants)}))

(defn- runs
  "[start end) index ranges of consecutive keys sharing their first `depth`
  values: the span of one header label."
  [keys depth]
  (->> (range (count keys))
       (partition-by #(subvec (nth keys %) 0 depth))
       (mapv (fn [indexes] [(first indexes) (inc (last indexes))]))))

(defn- matrix-label
  [text x y & {:keys [size weight muted?]
               :or {size matrix-label-size weight 400 muted? false}}]
  {:text text :x x :y y :size size :weight weight :muted? muted?})

(defn- label-width
  [text size]
  (:width (board-text-metrics text size)))

(defn- set-summary
  [{:keys [axes variants]}]
  (if (seq axes)
    (tr "smallpen.components-page.properties"
        (str/join " × " (map :name axes))
        (count variants))
    (tr "smallpen.components-page.no-properties")))

(defn- component-set-block
  "Layout of one Component Set on the Components page, its top-left corner at
  (x y). A set with axes is a variant container laid out as an axis table
  (`variant-matrix`): inside its padding the property summary, the column
  headers, the row headers on the left and the variant mains in their
  cells. Every column is as wide as its widest variant and every row as
  tall as its tallest, so mains never overlap. Labels are data: the page
  draws them as locked decoration under the container, never inside it. A
  set without axes is its single main. Penpot titles both with the name."
  [component-id component-set x y]
  (let [variants (:variants component-set)
        root     (fn [variant] (lookup (:nodes variant) (:rootId variant)))
        size     (fn [variant key] (or (key (root variant)) 0))
        place    (fn [variant offset-x offset-y]
                   {:component-id component-id
                    :component-set component-set
                    :variant variant
                    :offset-x offset-x
                    :offset-y offset-y})]
    (if-not (variant-container? component-set)
      (let [variant (first variants)]
        {:component-id component-id
         :component-set component-set
         :labels []
         :placements (if variant [(place variant x y)] [])
         :width (if variant (size variant :width) 0)
         :height (if variant (size variant :height) 0)})
      (let [{:keys [column-axes row-axes columns rows cells]}
            (variant-matrix component-set)
            gap          variant-container-gap
            padding      variant-container-padding
            grouped?     (= 2 (count column-axes))
            ;; Variants with the same values (an edit in progress) share a
            ;; cell and stack in it.
            members      (group-by (juxt :column :row) cells)
            stack-height (fn [cells]
                           (+ (reduce + (map #(size (:variant %) :height) cells))
                              (* gap (dec (count cells)))))
            slot-y       (into {}
                               (mapcat (fn [[_ cells]]
                                         (map (fn [cell offset]
                                                [(:id (:variant cell)) offset])
                                              cells
                                              (reductions + 0 (map #(+ gap (size (:variant %) :height))
                                                                   cells)))))
                               members)
            group-label  (fn [key]
                           (str (:name (first column-axes)) ": " (value-text (first key))))
            widths       (mapv (fn [column]
                                 (reduce max
                                         (label-width (value-text (peek (nth columns column)))
                                                      matrix-label-size)
                                         (for [[[c _] cells] members
                                               :when (= c column)
                                               cell cells]
                                           (size (:variant cell) :width))))
                               (range (count columns)))
            ;; A group label spans its columns: widen the last one if needed.
            widths       (if grouped?
                           (reduce (fn [widths [start end]]
                                     (let [span (+ (reduce + (subvec widths start end))
                                                   (* gap (- end start 1)))
                                           need (+ gap (label-width (group-label (nth columns start))
                                                                    matrix-label-size))]
                                       (cond-> widths
                                         (< span need) (update (dec end) + (- need span)))))
                                   widths
                                   (runs columns 1))
                           widths)
            heights      (mapv (fn [row]
                                 (reduce max
                                         matrix-header-height
                                         (for [[[_ r] cells] members
                                               :when (= r row)]
                                           (stack-height cells))))
                               (range (count rows)))
            col-x        (grid-offsets widths gap)
            row-y        (grid-offsets heights gap)
            row-label-w  (mapv (fn [index]
                                 (+ 16 (reduce max 0 (map #(label-width (value-text (nth % index))
                                                                        matrix-label-size)
                                                          rows))))
                               (range (count row-axes)))
            corner       (when (seq row-axes)
                           (str (str/join " · " (map :name row-axes))
                                " / " (:name (peek column-axes))))
            corner-w     (if corner
                           (max (reduce + row-label-w)
                                (+ 16 (label-width corner matrix-label-size)))
                           0)
            summary      (set-summary component-set)
            header-y     (+ y padding matrix-summary-height)
            values-y     (+ header-y (* (dec (count column-axes)) matrix-header-height))
            cells-x      (+ x padding corner-w)
            cells-y      (+ header-y (* (count column-axes) matrix-header-height) matrix-label-gap)
            width        (max (+ (* 2 padding) (label-width summary matrix-label-size))
                              (+ (- cells-x x) (peek col-x) (or (peek widths) 0) padding))
            height       (+ (- cells-y y) (peek row-y) (or (peek heights) 0) padding)
            column-x     (fn [column] (+ cells-x (nth col-x column)))
            cell-y       (fn [row] (+ cells-y (nth row-y row)))]
        {:component-id component-id
         :component-set component-set
         :container {:x x :y y :width width :height height}
         :labels (vec
                  (concat
                   [(matrix-label summary (+ x padding) (+ y padding) :muted? true)]
                   (when grouped?
                     (map (fn [[start _]]
                            (matrix-label (group-label (nth columns start))
                                          (column-x start) header-y :weight 600))
                          (runs columns 1)))
                   (map-indexed (fn [column key]
                                  (matrix-label (value-text (peek key)) (column-x column) values-y))
                                columns)
                   (when corner
                     [(matrix-label corner (+ x padding) values-y :muted? true)])
                   ;; One header column per row axis; a value shows where it
                   ;; starts a run, like a pivot table.
                   (for [index (range (count row-axes))
                         [start _] (runs rows (inc index))]
                     (matrix-label (value-text (nth (nth rows start) index))
                                   (+ x padding (reduce + (subvec row-label-w 0 index)))
                                   (cell-y start)
                                   :weight (if (< index (dec (count row-axes))) 600 400)))))
         :placements (mapv (fn [{:keys [variant column row]}]
                             (place variant
                                    (column-x column)
                                    (+ (cell-y row) (get slot-y (:id variant) 0))))
                           cells)
         :width width
         :height height}))))

(defn- offset-component-set-block
  "Move an already computed block from the origin to its page position."
  [block x y]
  (let [offset (fn [position]
                 (-> position (update :x + x) (update :y + y)))]
    (cond-> (-> block
                (update :labels #(mapv offset %))
                (update :placements
                        #(mapv (fn [placement]
                                 (-> placement
                                     (update :offset-x + x)
                                     (update :offset-y + y)))
                               %)))
      (:container block)
      (update :container offset))))

(defn- ordered-component-sets
  "Component Sets in Package order: component entry order, then set order
  inside the entry."
  [snapshot]
  (->> (component-entries snapshot)
       (mapcat :componentSets)
       (filter :id)
       (mapv (juxt :id identity))))

(defn- located-components
  "Components defined on a screen (their main lives on that screen's page),
  in Package order."
  [snapshot]
  (->> (component-entries snapshot)
       (remove #(sequential? (:componentSets %)))
       (filterv :id)))

(defn- located-page-name
  [snapshot {:keys [screenId presentationId]}]
  (some (fn [screen]
          (when (= (:id screen) screenId)
            (some #(when (= (:id %) presentationId)
                     (presentation-page-name screen %))
                  (:presentations screen))))
        (map #(lookup (:entries snapshot) %)
             (get-in snapshot [:manifest :entries :screens]))))

(defn- located-card
  [snapshot component x y]
  (let [name  (str (:name component))
        page  (tr "smallpen.components-page.located-page"
                  (or (located-page-name snapshot component) "—"))
        width (max 220 (+ 32 (label-width name 14)) (+ 32 (label-width page matrix-label-size)))]
    {:width width
     :height 64
     :box {:x x :y y :width width :height 64}
     :labels [(matrix-label name (+ x 16) (+ y 12) :size 14 :weight 600)
              (matrix-label page (+ x 16) (+ y 36) :muted? true)]}))

(defn- flowed
  "Items built by `build` (fn [item x y]) at the places a greedy row flow
  gives them, and the y below the last row."
  [items build x y width gap]
  (let [{:keys [positions end-y]} (flow-layout items x y width gap gap)]
    {:items (mapv (fn [item [px py]] (build item px py)) items positions)
     :end-y (if (seq items) end-y y)}))

(defn components-page-layout
  "The Components page from top to bottom: a header, one section per
  component category with its Component Sets flowed in rows (both in
  Package order; sets without a category come last), and a section of
  cards for the components defined on screens. Positions are derived from
  the Package on every projection and never stored."
  [snapshot]
  (let [sets      (ordered-component-sets snapshot)
        located   (located-components snapshot)
        category  #(let [value (str/trim (str (or (:category (second %)) "")))]
                     (when-not (str/blank? value) value))
        by-name   (->> (group-by category sets)
                       (sort-by (fn [[name _]]
                                  (if (some? name)
                                    (d/index-of (distinct (map category sets)) name)
                                    js/Number.MAX_SAFE_INTEGER))))
        blocks    (into {}
                        (map (fn [[component-id component-set]]
                               [component-id (component-set-block component-id component-set 0 0)]))
                        sets)
        sized     (fn [[component-id _]] (get blocks component-id))
        width     (reduce max page-content-width (map :width (vals blocks)))
        header    [(matrix-label (tr "smallpen.components-page.title") 0 0 :size 28 :weight 700)
                   (matrix-label (tr "smallpen.components-page.summary"
                                     (count sets)
                                     (reduce + (map #(count (:variants (second %))) sets))
                                     (count located))
                                 0 48 :size 13 :muted? true)
                   (matrix-label (tr "smallpen.components-page.edit-note") 0 72 :size 13 :muted? true)
                   (matrix-label (tr "smallpen.components-page.theme-note") 0 96 :size 13 :muted? true)]
        {:keys [sections y]}
        (reduce (fn [{:keys [y] :as acc} [name sets]]
                  (let [title  (or name (tr "smallpen.components-page.uncategorized"))
                        blocks (flowed (map sized sets)
                                       offset-component-set-block
                                       0 (+ y 88) width page-block-gap)]
                    (-> acc
                        (update :sections conj
                                {:key (str "section/" name)
                                 :name title
                                 :labels [(matrix-label title 0 y :size 22 :weight 600)]
                                 :rule {:x 0 :y (+ y 40) :width width :height 1}
                                 :blocks (:items blocks)})
                        (assoc :y (+ (:end-y blocks) page-section-gap)))))
                {:sections [] :y 200}
                by-name)
        cards     (when (seq located)
                    (flowed (map #(assoc (located-card snapshot % 0 0) :component %) located)
                            (fn [{:keys [component]} x y]
                              (assoc (located-card snapshot component x y) :component component))
                            0 (+ y 100) width 16))]
    {:header header
     :sections sections
     :blocks (vec (mapcat :blocks sections))
     :located (when cards
                {:labels [(matrix-label (tr "smallpen.components-page.located-title") 0 y
                                        :size 22 :weight 600)
                          (matrix-label (tr "smallpen.components-page.located-note") 0 (+ y 40)
                                        :size 13 :muted? true)]
                 :rule {:x 0 :y (+ y 64) :width width :height 1}
                 :cards (:items cards)})}))

(defn- variant-container-shape
  "The board Penpot draws around the variants of one Component Set: the
  variant container, named after the set, holding the variant mains with the
  first variant on top (Penpot's primary variant is the last child)."
  [snapshot {:keys [component-id component-set container placements]}]
  (let [container-id (runtime-id snapshot :components component-id)]
    (cts/setup-shape
     {:id container-id
      :type :frame
      :name (component-set-full-name component-set)
      :x (:x container)
      :y (:y container)
      :width (:width container)
      :height (:height container)
      :parent-id uuid/zero
      :frame-id uuid/zero
      :is-variant-container true
      :fills []
      :strokes [{:stroke-alignment :inner
                 :stroke-style :solid
                 :stroke-color "#bb97d8"
                 :stroke-opacity 1
                 :stroke-width 2}]
      :r1 20 :r2 20 :r3 20 :r4 20
      :shapes (->> placements
                   (map (fn [{:keys [variant]}]
                          (runtime-id snapshot
                                      :componentNodes
                                      component-id
                                      (:id variant)
                                      (:rootId variant))))
                   (reverse)
                   (vec))
      :plugin-data {:smallpen {"component-id" component-id}}})))

(defn- in-variant-container
  "The shapes of one variant main moved under its variant container: the
  root becomes a variant (Penpot names it after the container and derives
  its variant name from the property values), and shapes framed by the page
  are framed by the container instead."
  [shapes container-id component-set variant root-id]
  (into {}
        (map (fn [[id shape]]
               [id (cond-> shape
                     (= uuid/zero (:frame-id shape))
                     (assoc :frame-id container-id)

                     (= id root-id)
                     (assoc :parent-id container-id
                            :name (component-set-full-name component-set)
                            :variant-id container-id
                            :variant-name (ctv/properties-to-name
                                           (variant-properties component-set
                                                               variant))))]))
        shapes))

(def ^:private components-decoration
  {:smallpen {"components-page" "decoration"}})

(defn- components-decoration-id
  "Stable id of a Components page decoration: the page id with its low bits
  taken from hashes of `key`, so a reprojection keeps every label's id."
  [page-id key]
  (let [parts (uuid/get-unsigned-parts page-id)]
    (uuid/from-unsigned-parts (aget parts 0)
                              (aget parts 1)
                              (bit-or 0x80000000 (bit-and (hash key) 0x3fffffff))
                              (hash (str key "/")))))

(defn- decoration-label-shape
  [snapshot id parent-id {:keys [text x y size weight muted?]}]
  (let [{:keys [width height]} (board-text-metrics text size)]
    (cts/setup-shape
     {:id id
      :type :text
      :name text
      :x x :y y
      :width width
      :height height
      :grow-type :fixed
      :parent-id parent-id
      :frame-id uuid/zero
      :blocked true
      :content (project-text-content
                snapshot
                text
                [{:color (if muted? "#6b7280" "#111827") :type "solid"}]
                {:fontSize size :fontWeight weight}
                nil)
      :plugin-data components-decoration})))

(defn- decoration-box-shape
  [id name parent-id {:keys [x y width height]} fill stroke]
  (cts/setup-shape
   {:id id
    :type :rect
    :name name
    :x x :y y
    :width width
    :height height
    :parent-id parent-id
    :frame-id uuid/zero
    :blocked true
    :fills [{:fill-color fill :fill-opacity 1}]
    :strokes (if stroke
               [{:stroke-alignment :inner
                 :stroke-style :solid
                 :stroke-color stroke
                 :stroke-opacity 1
                 :stroke-width 1}]
               [])
    :r1 8 :r2 8 :r3 8 :r4 8
    :plugin-data components-decoration}))

(defn- decoration-group
  "A locked group of Components page decoration, flat: the group shape, then
  every shape inside it. Each part is a fn of the group id returning its
  child followed by the child's own descendants."
  [page-id key name parent-id parts]
  (let [id    (components-decoration-id page-id key)
        trees (mapv #(% id) parts)
        rect  (grc/join-rects (map (comp :selrect first) trees))]
    (into [(cts/setup-shape
            {:id id
             :type :group
             :name name
             :x (:x rect) :y (:y rect)
             :width (:width rect)
             :height (:height rect)
             :parent-id parent-id
             :frame-id uuid/zero
             :blocked true
             :shapes (mapv (comp :id first) trees)
             :plugin-data components-decoration})]
          cat
          trees)))

(defn- components-page-decorations
  "The locked label groups of the Components page, one per page part: the
  header, each category section (its title, a rule and one group of labels
  per Component Set) and the located components with their cards. They sit
  beside the variant containers, never inside them, and are never written
  back to the Package."
  [snapshot page-id {:keys [header sections located]}]
  (let [labels (fn [key labels]
                 (map-indexed (fn [index label]
                                (fn [parent]
                                  [(decoration-label-shape
                                    snapshot
                                    (components-decoration-id page-id (str key "/label/" index))
                                    parent
                                    label)]))
                              labels))
        box    (fn [key name rect fill stroke]
                 (fn [parent]
                   [(decoration-box-shape (components-decoration-id page-id key)
                                          name parent rect fill stroke)]))
        rule   (fn [key rect]
                 (box (str key "/rule") (tr "smallpen.components-page.divider") rect "#c9ccd4" nil))]
    (cond-> [(decoration-group page-id "header" (tr "smallpen.components-page.title")
                               uuid/zero (labels "header" header))]
      :always
      (into (map (fn [{:keys [key name blocks] :as section}]
                   (decoration-group
                    page-id key name uuid/zero
                    (concat (labels key (:labels section))
                            [(rule key (:rule section))]
                            (map (fn [{:keys [component-id component-set] :as block}]
                                   (fn [parent]
                                     (decoration-group
                                      page-id (str "set/" component-id)
                                      (tr "smallpen.components-page.labels-layer"
                                          (:name component-set))
                                      parent
                                      (labels (str "set/" component-id) (:labels block)))))
                                 blocks))))
                 sections))

      (some? located)
      (conj (decoration-group
             page-id "located" (tr "smallpen.components-page.located-title") uuid/zero
             (concat (labels "located" (:labels located))
                     [(rule "located" (:rule located))]
                     (mapcat (fn [{:keys [component] :as card}]
                               (let [key (str "located/" (:id component))]
                                 (cons (box key (str (:name component)) (:box card)
                                            "#ffffff" "#d1d5db")
                                       (labels key (:labels card)))))
                             (:cards located))))))))

(defn project-components-page
  "One synthetic page holding the main instance of every Component Set variant.
  Penpot resolves a component through (main-instance-page, main-instance-id),
  so the shapes must live on a real page; this page exists only in the
  projection and is never written back to the Package. A set with axes is a
  native Penpot variant container (its axes are the variant properties).
  Locked label groups (`components-page-decorations`) make the page read as
  an overview of every component."
  [snapshot components {:keys [blocks] :as layout}]
  (let [page-id  (-> snapshot :runtime :componentsPage uuid/parse)
        labels   (components-page-decorations snapshot page-id layout)
        shapes   (reduce
                  (fn [acc {:keys [component-set placements] :as block}]
                    (let [container? (variant-container? component-set)
                          container  (when container?
                                       (variant-container-shape snapshot block))]
                      (reduce
                       (fn [acc {:keys [component-id variant] :as placement}]
                         (let [shapes (project-variant-shapes snapshot
                                                              components
                                                              placement)
                               root   (runtime-id snapshot
                                                  :componentNodes
                                                  component-id
                                                  (:id variant)
                                                  (:rootId variant))]
                           (merge acc
                                  (if container?
                                    (in-variant-container shapes
                                                          (:id container)
                                                          component-set
                                                          variant
                                                          root)
                                    shapes))))
                       (cond-> acc
                         container? (assoc (:id container) container))
                       placements)))
                  (into {} (comp cat (map (juxt :id identity))) labels)
                  blocks)
        root-ids (into (mapv (comp :id first) labels)
                       (map (fn [{:keys [component-id component-set placements]}]
                              (if (variant-container? component-set)
                                (runtime-id snapshot :components component-id)
                                (let [{:keys [variant]} (first placements)]
                                  (runtime-id snapshot
                                              :componentNodes
                                              component-id
                                              (:id variant)
                                              (:rootId variant)))))
                            (filter #(or (variant-container? (:component-set %))
                                         (seq (:placements %)))
                                    blocks)))
        root-shape (-> (get-in ctp/empty-page-data [:objects uuid/zero])
                       (assoc :shapes root-ids))]
    (-> (ctp/make-empty-page {:id page-id :name "Components"})
        (assoc :objects (assoc shapes uuid/zero root-shape))
        (assoc :plugin-data {:smallpen {"components-page" true}}))))

(defn- flow-layout
  "Greedy wrapped-row layout for already-measured items. Returns a vector of
  [x y] positions aligned with items; items wider than content-width are
  still placed on their own row (nothing is dropped), and rows advance by
  the tallest item they contain."
  [items start-x start-y content-width row-gap column-gap]
  (loop [items       items
         positions   []
         cursor-x    start-x
         cursor-y    start-y
         row-height  0
         row-max-x   start-x]
    (if-let [{:keys [width height]} (first items)]
      (let [wrap? (and (> cursor-x start-x)
                       (> (+ cursor-x width) (+ start-x content-width)))]
        (if wrap?
          (recur items positions start-x (+ cursor-y row-height row-gap) 0 row-max-x)
          (recur (rest items)
                 (conj positions [cursor-x cursor-y])
                 (+ cursor-x width column-gap)
                 cursor-y
                 (max row-height height)
                 (max row-max-x (+ cursor-x width)))))
      {:positions positions
       :end-y (+ cursor-y row-height)
       :max-x row-max-x})))
