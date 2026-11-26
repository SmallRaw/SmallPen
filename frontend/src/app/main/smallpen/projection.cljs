;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection
  (:require
   [app.common.features :as features]
   [app.common.files.tokens :as cfo]
   [app.common.types.file :as ctf]
   [app.common.types.tokens-lib :as ctob]
   [app.main.smallpen.projection.assets :refer [asset-library
                                                project-color-library
                                                project-media-library
                                                project-typography-library]]
   [app.main.smallpen.projection.common :refer [component-index lookup]]
   [app.main.smallpen.projection.components :refer [component-set-index
                                                    project-component-sets
                                                    project-located-components
                                                    variant-placements]]
   [app.main.smallpen.projection.components-page :refer [components-page-layout
                                                         project-components-page]]
   [app.main.smallpen.projection.design-system :refer [project-design-system-page]]
   [app.main.smallpen.projection.pages :refer [project-canvas]]
   [app.main.smallpen.projection.shapes :as shapes]
   [app.main.smallpen.projection.tokens :refer [add-dtcg-token-set
                                                default-token-library
                                                foundation-token-data
                                                foundation-token-part
                                                project-token-library
                                                project-token-parts
                                                snapshot-dtcg-token-definitions
                                                token-library]]
   [shadow.resource :as rc]))

(def format-capabilities
  "The Web projection capabilities the Background must report. Generated from
  SmallPen core (npm run build:web-capabilities), never kept by hand here."
  (js->clj (js/JSON.parse (rc/inline "./web_capabilities.json")) :keywordize-keys true))

(def project-render-tree shapes/project-render-tree)
(def project-fragment shapes/project-fragment)

(defn- validate-capabilities!
  [snapshot]
  (let [remote (get-in snapshot [:formatCapabilities :webProjection])]
    (when-not (= format-capabilities remote)
      (throw (ex-info "SmallPen Web projection capabilities do not match Background"
                      {:type :validation
                       :code :smallpen-capability-mismatch
                       :expected format-capabilities
                       :actual remote})))))

(defn project-snapshot
  [snapshot {:keys [file-id libraries project-id]}]
  (validate-capabilities! snapshot)
  (let [snapshot   (assoc snapshot :libraries (or libraries []))
        manifest   (:manifest snapshot)
        components (component-index snapshot)
        sets       (component-set-index snapshot)
        placements (variant-placements sets)
        layout     (components-page-layout snapshot)
        assets     (asset-library snapshot)
        dtcg-tokens (snapshot-dtcg-token-definitions snapshot)
        library    (token-library snapshot)
        foundation (foundation-token-part snapshot)
        ;; A Product shows its Foundation's sets and themes first, then its
        ;; own, with its own selection of the Foundation's themes.
        tokens-lib (cond
                     (some? foundation)
                     (project-token-parts
                      (cond-> [foundation]
                        (some? library)
                        (conj {:owner snapshot
                               :library library
                               :active-theme-ids (:activeThemeIds library)})))

                     (some? library)
                     (project-token-library snapshot library)

                     (seq dtcg-tokens)
                     (ctob/make-tokens-lib)

                     :else
                     (default-token-library))
        tokens-lib (add-dtcg-token-set snapshot tokens-lib dtcg-tokens)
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
                        (or (seq (:blocks layout)) (some? (:located layout))))
                   (conj (project-components-page snapshot
                                                  components
                                                  layout))
                   (some? (-> snapshot :runtime :designSystemPage))
                   (conj (project-design-system-page snapshot placements)))
        data     (-> (ctf/make-file-data file-id nil)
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
                             (cond-> {"locator" (:locator snapshot)
                                      "package-id" (:packageId manifest)
                                      "revision" (:revision snapshot)}
                               (some? foundation)
                               (assoc "foundation-tokens"
                                      (foundation-token-data foundation)))}))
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
