;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.assets
  (:require
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [lookup runtime-id]]
   [app.main.smallpen.projection.styles :refer [project-font-id
                                                project-font-variant-id
                                                project-gradient
                                                project-media-reference
                                                project-paint-color]]))

(defn asset-library
  [snapshot]
  (some->> (first (get-in snapshot [:manifest :entries :assets]))
           (lookup (:entries snapshot))))

(defn project-color-library
  [snapshot colors]
  (into {}
        (map (fn [{:keys [id name paint path]}]
               (let [runtime-color-id (runtime-id snapshot :colors id)
                     {:keys [color opacity type]} paint]
                 [runtime-color-id
                  (cond-> {:id runtime-color-id
                           :name name
                           :path path}
                    (number? opacity) (assoc :opacity opacity)
                    (= type "solid")
                    (merge (let [paint (project-paint-color color opacity)]
                             (cond-> {:color (:color paint)}
                               (or (number? opacity) (not= 1 (:opacity paint)))
                               (assoc :opacity (:opacity paint)))))
                    (= type "image")
                    (assoc :image (project-media-reference snapshot
                                                           (:mediaRef paint)))
                    (or (= type "linear-gradient")
                        (= type "radial-gradient"))
                    (assoc :gradient (project-gradient paint)))])))
        colors))

(defn project-media-library
  [snapshot media]
  (let [file-id (-> snapshot :runtime :file uuid/parse)]
    (into {}
          (map (fn [{:keys [height id mimeType name path width]}]
                 (let [runtime-media-id (runtime-id snapshot :media id)]
                   [runtime-media-id
                    {:file-id file-id
                     :height height
                     :id runtime-media-id
                     :is-local true
                     :media-id (runtime-id snapshot :mediaStorage id)
                     :mtype mimeType
                     :name name
                     :path path
                     :width width}])))
          media)))

(defn project-typography-library
  [snapshot typographies]
  (into {}
        (map (fn [{:keys [id name path style]}]
               (let [{:keys [fontFamily fontId fontSize fontStyle fontVariantId
                             fontWeight letterSpacing lineHeight
                             textTransform]} style
                     runtime-typography-id (runtime-id snapshot
                                                       :typographies
                                                       id)
                     projected-font-id (project-font-id snapshot
                                                        fontId
                                                        fontFamily)]
                 [runtime-typography-id
                  {:id runtime-typography-id
                   :name name
                   :path path
                   :font-family fontFamily
                   :font-id projected-font-id
                   :font-size (str fontSize)
                   :font-style fontStyle
                   :font-variant-id (project-font-variant-id snapshot
                                                             projected-font-id
                                                             fontVariantId
                                                             fontWeight
                                                             fontStyle)
                   :font-weight (str fontWeight)
                   :letter-spacing (str letterSpacing)
                   :line-height (str lineHeight)
                   :text-transform textTransform}])))
        typographies))
