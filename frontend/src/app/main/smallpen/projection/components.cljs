;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.components
  (:require
   [app.common.path-names :as cpn]
   [app.common.types.variant :as ctv]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [component-entries
                                                lookup
                                                parent-index
                                                runtime-id]]
   [app.main.smallpen.projection.geometry :refer [absolute-origins
                                                  root-origin
                                                  shift-origins
                                                  with-layout-offset]]
   [app.main.smallpen.projection.shapes :refer [project-node resolve-booleans]]))

(defn- component-plugin-data
  [component-id variant-id node-id]
  {:smallpen
   {"component-id" component-id
    "node-id" node-id
    "variant-id" variant-id}})

(defn component-set-index
  "Component Sets, the canonical SmallPen form: one record per set, each holding
  its axes and the variants that own the actual node trees."
  [snapshot]
  (->> (component-entries snapshot)
       (mapcat :componentSets)
       (filter :id)
       (map (juxt :id identity))
       (into {})))

(def ^:private component-grid-gap 80)

(def ^:private component-grid-columns 6)

(defn variant-properties
  "Penpot variant properties of one variant: one {:name :value} per axis, in
  axis order. Penpot names properties uniquely, so a repeated axis name gets
  Penpot's numbered suffix."
  [component-set variant]
  (let [names (->> (:axes component-set)
                   (mapv (fn [axis] {:name (:name axis) :value ""}))
                   (ctv/update-number-in-repeated-prop-names)
                   (mapv :name))]
    (mapv (fn [axis name]
            {:name name
             :value (str (or (lookup (:selection variant) (:id axis)) ""))})
          (:axes component-set)
          names)))

(defn- component-set-path
  "The Assets folder of a Component Set's components: its category."
  [component-set]
  (cpn/clean-path (str (or (:category component-set) ""))))

(defn component-set-full-name
  "Penpot names a variant container and its mains after the components'
  folder and name together."
  [component-set]
  (cpn/merge-path-item (component-set-path component-set) (:name component-set)))

(defn variant-container?
  "A Component Set with axes is a Penpot variant container holding one main
  per variant. One without axes has a single variant: a plain component."
  [component-set]
  (boolean (seq (:axes component-set))))

(defn grid-offsets
  "Start offset of every track (column or row): the sum of the widest cell
  of each earlier track plus one gap per track."
  ([sizes]
   (grid-offsets sizes component-grid-gap))
  ([sizes gap]
   (vec (reductions (fn [offset size] (+ offset size gap))
                    0
                    (butlast sizes)))))

(defn variant-placements
  "Lay every variant of every Component Set out on one grid so their main
  instances never overlap: each column is as wide as its widest variant and
  each row as tall as its tallest. One entry per variant, in a stable order."
  [component-sets]
  (let [placements (->> component-sets
                        (sort-by key)
                        (mapcat (fn [[component-id component-set]]
                                  (map (fn [variant]
                                         {:component-id component-id
                                          :component-set component-set
                                          :root (lookup (:nodes variant) (:rootId variant))
                                          :variant variant})
                                       (:variants component-set))))
                        (map-indexed (fn [index placement]
                                       (assoc placement
                                              :column (mod index component-grid-columns)
                                              :row (quot index component-grid-columns))))
                        (vec))
        track-sizes (fn [track size]
                      (->> placements
                           (group-by track)
                           (sort-by key)
                           (mapv (fn [[_ cells]]
                                   (reduce max 0 (map #(or (size (:root %)) 0) cells))))))
        columns    (grid-offsets (track-sizes :column :width))
        rows       (grid-offsets (track-sizes :row :height))]
    (mapv (fn [{:keys [column row] :as placement}]
            (-> placement
                (dissoc :column :row)
                (assoc :offset-x (nth columns column)
                       :offset-y (nth rows row))))
          placements)))

(defn project-variant-shapes
  "Project one variant's node tree into Penpot shapes. The variant root becomes
  the main instance root of that variant's component. The tree origin lands
  EXACTLY on (offset-x offset-y) regardless of the root node's own x/y, and
  shapes are built at their final coordinates (DSE-R08)."
  [snapshot components {:keys [component-id variant offset-x offset-y]
                        :or {offset-x 0 offset-y 0}}]
  (let [variant-id (:id variant)
        nodes      (:nodes variant)
        root-id    (:rootId variant)
        parents    (parent-index nodes)
        node-path  [:componentNodes component-id variant-id]
        base-origins (absolute-origins nodes [root-id])
        [root-x root-y] (root-origin base-origins nodes root-id)
        origins    (shift-origins base-origins
                                  (- offset-x root-x)
                                  (- offset-y root-y))
        plugin-data (with-layout-offset
                      #(component-plugin-data component-id variant-id %)
                      (- offset-x root-x)
                      (- offset-y root-y))
        cmp-id     (runtime-id snapshot :variants component-id variant-id)
        file-id    (-> snapshot :runtime :file uuid/parse)]
    (->> nodes
         (map (fn [[_ node]]
                (cond-> (project-node snapshot
                                      components
                                      node-path
                                      plugin-data
                                      origins
                                      nodes
                                      parents
                                      #{root-id}
                                      node)
                  (= (:id node) root-id)
                  (assoc :component-id cmp-id
                         :component-file file-id
                         :component-root true
                         :main-instance true))))
         (map (juxt :id identity))
         (into {})
         resolve-booleans)))

(defn project-component-sets
  "One Penpot component per variant, named after its Component Set. The
  variants of a set with axes belong to its variant container (:variant-id)
  and carry the axis values as variant properties."
  [snapshot blocks]
  (into {}
        (mapcat
         (fn [{:keys [component-id component-set placements]}]
           (let [container-id (when (variant-container? component-set)
                                (runtime-id snapshot :components component-id))]
             (map (fn [{:keys [variant]}]
                    (let [cmp-id (runtime-id snapshot
                                             :variants
                                             component-id
                                             (:id variant))]
                      [cmp-id
                       (cond-> {:id cmp-id
                                :name (:name component-set)
                                :path (component-set-path component-set)
                                :main-instance-id (runtime-id snapshot
                                                              :componentNodes
                                                              component-id
                                                              (:id variant)
                                                              (:rootId variant))
                                :main-instance-page (-> snapshot
                                                        :runtime
                                                        :componentsPage
                                                        uuid/parse)}
                         (some? container-id)
                         (assoc :variant-id container-id
                                :variant-properties (variant-properties
                                                     component-set
                                                     variant)))]))
                  placements))))
        blocks))

(defn project-located-components
  [snapshot components]
  (into {}
        (map (fn [[component-id {:keys [annotation mainNodeId name path
                                        presentationId screenId]}]]
               (let [cmp-id (runtime-id snapshot :components component-id)]
                 [cmp-id
                  (cond-> {:id cmp-id
                           :name name
                           :path path
                           :main-instance-id (runtime-id snapshot
                                                         :nodes
                                                         screenId
                                                         presentationId
                                                         mainNodeId)
                           :main-instance-page (runtime-id snapshot
                                                           :pages
                                                           screenId
                                                           presentationId)}
                    (some? annotation) (assoc :annotation annotation))])))
        components))
