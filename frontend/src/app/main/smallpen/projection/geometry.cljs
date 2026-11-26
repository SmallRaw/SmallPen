;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.geometry
  (:require
   [app.common.geom.matrix :as gmt]
   [app.common.geom.point :as gpt]
   [app.common.geom.rect :as grc]
   [app.common.math :as mth]
   [app.common.types.path :as path]
   [app.main.smallpen.projection.common :refer [lookup]]))

(def ^:private quarter-turns
  {0 [1 0] 90 [0 1] 180 [-1 0] 270 [0 -1]})

(defn translation-only?
  [matrix]
  (and (== 1 (:a matrix)) (== 0 (:b matrix))
       (== 0 (:c matrix)) (== 1 (:d matrix))))

(defn- node-matrix
  "The canonical node transform, the matrix render.mjs `nodeTransform`
  builds: move to x/y, then rotate and flip about the node center."
  [{:keys [x y width height rotation flipX flipY]}]
  (let [x        (or x 0)
        y        (or y 0)
        rotation (if (number? rotation) (mod rotation 360) 0)
        sx       (if (true? flipX) -1 1)
        sy       (if (true? flipY) -1 1)]
    (if (and (zero? rotation) (= 1 sx sy))
      (gmt/translate-matrix x y)
      (let [hw        (/ (or width 0) 2)
            hh        (/ (or height 0) 2)
            angle     (mth/radians rotation)
            [cos sin] (or (get quarter-turns rotation)
                          [(mth/cos angle) (mth/sin angle)])]
        (gmt/multiply (gmt/translate-matrix (+ x hw) (+ y hh))
                      (gmt/matrix (* cos sx) (* sin sx)
                                  (* (- sin) sy) (* cos sy)
                                  0 0)
                      (gmt/translate-matrix (- hw) (- hh)))))))

(defn child-geometry
  "Compose a node into its parent's absolute geometry. A mirrored parent turns
  its children the other way: diag(-1, 1)·R(t) = R(-t)·diag(-1, 1)."
  [{:keys [matrix rotation flip-x flip-y]} node]
  (let [own (if (number? (:rotation node)) (:rotation node) 0)
        hw  (/ (or (:width node) 0) 2)
        hh  (/ (or (:height node) 0) 2)]
    {:matrix   (gmt/multiply matrix (node-matrix node))
     ;; A node turns about its own center, so map that center through the
     ;; parent only: exact whenever the parent is.
     :center   (gpt/transform (gpt/point (+ (or (:x node) 0) hw)
                                         (+ (or (:y node) 0) hh))
                              matrix)
     :rotation (mod (if (not= flip-x flip-y)
                      (- rotation own)
                      (+ rotation own))
                    360)
     :flip-x   (not= flip-x (true? (:flipX node)))
     :flip-y   (not= flip-y (true? (:flipY node)))}))

(defn origin-geometry
  [offset-x offset-y]
  {:matrix   (gmt/translate-matrix offset-x offset-y)
   :rotation 0
   :flip-x   false
   :flip-y   false})

(defn absolute-origins
  "SmallPen node geometry is relative to the parent node: x/y, rotation and
  flips apply inside the parent's full transform (render.mjs composes the
  same matrices). Penpot shapes are absolute within the page. Compose every
  ancestor transform so both models agree: each entry holds the absolute
  :matrix plus the page-level :rotation and :flip-x/:flip-y Penpot stores.
  offsets shifts the whole tree, used to lay variants out side by side."
  ([nodes root-ids] (absolute-origins nodes root-ids 0 0))
  ([nodes root-ids offset-x offset-y]
   (letfn [(walk [origins node-id parent]
             (if-let [node (lookup nodes node-id)]
               (let [geometry (child-geometry parent node)]
                 (reduce (fn [acc child-id] (walk acc child-id geometry))
                         (assoc origins node-id geometry)
                         (:children node)))
               origins))]
     (reduce (fn [origins root-id]
               (walk origins root-id (origin-geometry offset-x offset-y)))
             {}
             root-ids))))

(defn geometry-origin
  "Penpot x/y of a width x height box placed by geometry: the selrect corner
  around the transformed center."
  [{:keys [matrix center]} width height]
  (if (translation-only? matrix)
    [(:e matrix) (:f matrix)]
    (let [center (or center
                     (gpt/transform (gpt/point (/ width 2) (/ height 2))
                                    matrix))]
      [(- (:x center) (/ width 2)) (- (:y center) (/ height 2))])))

(defn root-origin
  "Penpot x/y of a projected subtree root, the point shift-origins moves."
  [origins nodes root-id]
  (let [root (lookup nodes root-id)]
    (if-let [geometry (lookup origins root-id)]
      (geometry-origin geometry (or (:width root) 0) (or (:height root) 0))
      [0 0])))

(defn shift-origins
  "Translate every accumulated origin by (delta-x delta-y). Used to place a
  projected subtree at an exact board position: shapes must be BUILT at their
  final x/y (setup-shape derives selrect/points from them), never moved
  afterwards (DSE-R08)."
  [origins delta-x delta-y]
  (let [delta (gmt/translate-matrix delta-x delta-y)]
    (into {}
          (map (fn [[node-id geometry]]
                 [node-id (-> geometry
                              (update :matrix #(gmt/multiply delta %))
                              (update :center gpt/transform delta))]))
          origins)))

(defn with-layout-offset
  "Wrap a plugin-data builder so every shape of a tree drawn away from its
  source placement records that shift as \"layout-offset\" (\"dx dy\").
  Penpot reports the copy's page-absolute geometry; the commit sends the
  shift along so the adapter maps an edit back to the source node."
  [plugin-data-fn delta-x delta-y]
  (fn [node-id]
    (assoc-in (plugin-data-fn node-id)
              [:smallpen "layout-offset"]
              (str delta-x " " delta-y))))

(defn linear-part
  [matrix]
  (gmt/matrix (:a matrix) (:b matrix) (:c matrix) (:d matrix) 0 0))

(defn project-path-geometry
  "Penpot path content is page-absolute and already turned, so map the local
  pathData through the node's absolute matrix. A turned path keeps its local
  bounds as selrect around the turned center, like Penpot's own transforms."
  [path-data matrix]
  (let [content (path/from-string path-data)]
    (if (translation-only? matrix)
      {:content (path/move-content content
                                   (gpt/point (:e matrix) (:f matrix)))}
      (let [bounds (path/calc-selrect content)
            center (gpt/transform (grc/rect->center bounds) matrix)]
        {:content (path/transform-content content matrix)
         :selrect (grc/center->rect center (:width bounds) (:height bounds))
         :points  (mapv #(gpt/transform % matrix) (grc/rect->points bounds))}))))
