;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection
  (:require
   [app.common.features :as features]
   [app.common.files.tokens :as cfo]
   [app.common.types.file :as ctf]
   [app.main.smallpen.projection.assets :refer [asset-library
                                                project-color-library
                                                project-media-library
                                                project-typography-library]]
   [app.main.smallpen.projection.common :refer [component-index lookup]]
   [app.main.smallpen.projection.components :refer [project-component-sets
                                                    project-located-components]]
   [app.main.smallpen.projection.components-page :refer [components-page-layout
                                                         project-components-page]]
   [app.main.smallpen.projection.pages :refer [project-canvas]]
   [app.main.smallpen.projection.shapes :as shapes]
   [app.main.smallpen.projection.tokens :refer [default-token-library
                                                project-token-library
                                                token-library]]))

(def project-render-tree shapes/project-render-tree)

(defn project-snapshot
  [snapshot {:keys [file-id libraries project-id]}]
  (let [snapshot   (assoc snapshot :libraries (or libraries []))
        manifest   (:manifest snapshot)
        components (component-index snapshot)
        layout     (components-page-layout snapshot)
        assets     (asset-library snapshot)
        library    (token-library snapshot)
        tokens-lib (if (some? library)
                     (project-token-library snapshot library)
                     (default-token-library))
        screens      (into {}
                           (map (fn [entry]
                                  (let [screen (lookup (:entries snapshot) entry)]
                                    [(:id screen) screen])))
                           (get-in manifest [:entries :screens]))
        ;; Canvases come from the Background (core canvases.mjs), in order.
        screen-pages (mapv #(project-canvas snapshot components screens %)
                           (get-in snapshot [:runtime :canvases]))
        pages    (cond-> screen-pages
                   (and (some? (-> snapshot :runtime :componentsPage))
                        (seq (:blocks layout)))
                   (conj (project-components-page snapshot
                                                  components
                                                  layout)))
        data     (-> (ctf/make-file-data file-id nil)
                     (cond-> (:baseFontSize manifest)
                       (ctf/set-base-font-size (:baseFontSize manifest)))
                     (assoc :pages (mapv :id pages))
                     (assoc :pages-index (into {} (map (juxt :id identity)) pages))
                     (assoc :components
                            (merge (project-located-components snapshot components)
                                   (project-component-sets snapshot (:blocks layout))))
                     (cond-> (some? assets)
                       (assoc :colors
                              (project-color-library snapshot
                                                     (:colors assets))
                              :media
                              (project-media-library snapshot
                                                     (:media assets))
                              :typographies
                              (project-typography-library
                               snapshot
                               (:typographies assets))))
                     (assoc :tokens-lib tokens-lib
                            :tokens-status (cfo/make-tokens-status-from-lib tokens-lib))
                     (assoc :plugin-data
                            {:smallpen
                             {"locator" (:locator snapshot)
                              "package-id" (:packageId manifest)
                              "revision" (:revision snapshot)}}))
        file     (-> (ctf/make-file
                      {:id file-id
                       :project-id project-id
                       :name (:name manifest)
                       :features features/default-features
                       :metadata {:generated-by "smallpen"}}
                      :create-page false)
                     (assoc :backend :smallpen)
                     (assoc :permissions
                            {:type :membership
                             :is-owner true
                             :is-admin true
                             :can-edit (not (true? (get-in snapshot
                                                           [:packageStatus
                                                            :readOnly])))
                             :can-read true
                             :is-logged true})
                     (assoc :data data))]
    {:file file
     :runtime (:runtime snapshot)}))
