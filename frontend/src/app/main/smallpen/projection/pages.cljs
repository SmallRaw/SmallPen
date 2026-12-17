;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.pages
  (:require
   [app.common.data :as d]
   [app.common.types.page :as ctp]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [lookup
                                                node-runtime-id
                                                parent-index
                                                presentation-root-ids
                                                runtime-id
                                                screen-plugin-data]]
   [app.main.smallpen.projection.geometry :refer [absolute-origins]]
   [app.main.smallpen.projection.shapes :refer [project-node resolve-booleans]]))

(defn- project-prototype-flows
  [snapshot screen-id presentation-id flows]
  (into {}
        (map (fn [{:keys [id name startingNodeId]}]
               (let [flow-id (uuid/parse id)]
                 [flow-id
                  {:id flow-id
                   :name name
                   :starting-frame (runtime-id snapshot
                                               :nodes
                                               screen-id
                                               presentation-id
                                               startingNodeId)}])))
        flows))

(defn- show-interaction-destinations
  "A nested board an interaction navigates to stays a View mode screen, as
  Penpot shows a hidden board once it becomes a destination, unless the
  Package hides it explicitly."
  [nodes shapes]
  (reduce (fn [shapes id]
            (let [node-id (get-in shapes [id :plugin-data :smallpen "node-id"])]
              (if (and (true? (get-in shapes [id :hide-in-viewer]))
                       (nil? (:hide-in-viewer (lookup nodes node-id))))
                (update shapes id dissoc :hide-in-viewer)
                shapes)))
          shapes
          (into #{} (comp (mapcat :interactions) (keep :destination)) (vals shapes))))

(defn presentation-page-name
  [screen presentation]
  (if (= (:name screen) (:name presentation))
    (:name screen)
    (str (:name screen) " · " (:name presentation))))

(defn- presentation-parts
  "The shapes, top-level shape ids and prototype flows of one page version,
  for the canvas it is drawn on."
  [snapshot components screen presentation]
  (let [screen-id       (:id screen)
        presentation-id (:id presentation)
        page-id         (runtime-id snapshot :pages screen-id presentation-id)
        nodes           (:nodes presentation)
        root-ids        (presentation-root-ids presentation)
        root-id-set     (set root-ids)
        parents         (parent-index nodes)
        node-path       [:nodes screen-id presentation-id]
        origins         (absolute-origins nodes root-ids)
        shapes          (->> nodes
                             (map (fn [[_ node]]
                                    (project-node snapshot
                                                  components
                                                  node-path
                                                  #(cond-> (screen-plugin-data screen-id presentation-id %)
                                                     (and (contains? root-id-set %) (:platform presentation))
                                                     (update :smallpen assoc
                                                             "screen-name" (:name screen)
                                                             "platform" (:platform presentation)))
                                                  origins
                                                  nodes
                                                  parents
                                                  root-id-set
                                                  node)))
                             (map (juxt :id identity))
                             (into {})
                             resolve-booleans
                             (show-interaction-destinations nodes))
        flows           (project-prototype-flows snapshot
                                                 screen-id
                                                 presentation-id
                                                 (:prototypeFlows presentation))]
    {:shapes shapes
     :root-shape-ids (mapv #(node-runtime-id snapshot node-path %) root-ids)
     :flows flows
     :page-id page-id
     :presentation presentation
     :screen screen}))

(defn- page-settings
  "Apply legacy board settings first, then settings shared by the canvas."
  [page presentation]
  (cond-> page
    (:background-token presentation)
    (assoc :background-token (:background-token presentation))

    (:guides presentation)
    (assoc :guides
           (into {}
                 (map (fn [guide]
                        (let [id (uuid/parse (:id guide))]
                          [id (cond-> (assoc guide :id id :axis (keyword (:axis guide)))
                                (:frame-id guide) (update :frame-id uuid/parse))])))
                 (vals (:guides presentation))))

    (:default-grids presentation)
    (assoc :default-grids
           (into {}
                 (map (fn [[kind params]]
                        [(keyword kind) (cond-> params
                                          (:type params) (update :type keyword))]))
                 (:default-grids presentation)))

    (some? (:background presentation))
    (assoc :background (:background presentation))

    (some? (:pixel-grid-color presentation))
    (assoc :pixel-grid-color (:pixel-grid-color presentation))

    (some? (:pixel-grid-opacity presentation))
    (assoc :pixel-grid-opacity (:pixel-grid-opacity presentation))))

(defn project-canvas
  "One canvas as one Penpot page: every page version on it is a board, at the
  place the Background's canvas layout gave it (core canvases.mjs)."
  [snapshot components screens canvas]
  (let [parts      (mapv (fn [{:keys [screenId presentationId]}]
                           (let [screen (get screens screenId)]
                             (presentation-parts snapshot
                                                 components
                                                 screen
                                                 (d/seek #(= presentationId (:id %))
                                                         (:presentations screen)))))
                         (:boards canvas))
        page-id    (or (uuid/parse* (:pageId canvas)) (:page-id (first parts)))
        root-shape (-> (get-in ctp/empty-page-data [:objects uuid/zero])
                       (assoc :shapes (into [] (mapcat :root-shape-ids) parts)))
        flows      (into {} (mapcat :flows) parts)
        single     (when (= 1 (count parts)) (first parts))]
    (-> (ctp/make-empty-page {:id page-id :name (:name canvas)})
        (cond-> single (page-settings (:presentation single)))
        (page-settings (:settings canvas))
        (assoc :objects (into {uuid/zero root-shape} (mapcat :shapes) parts))
        (cond-> (seq flows)
          (assoc :flows flows))
        (assoc :plugin-data
               {:smallpen
                (cond-> {"canvas-id" (:id canvas)}
                  single (assoc "presentation-id" (get-in single [:presentation :id])
                                "screen-id" (get-in single [:screen :id])))}))))
