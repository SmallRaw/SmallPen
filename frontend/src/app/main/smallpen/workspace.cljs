;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.workspace
  (:require
   [app.common.uuid :as uuid]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.common :as dwc]
   [app.main.smallpen.backend :refer [application-state
                                      package-selector
                                      request
                                      workspace-promise]]
   [app.main.smallpen.projection :as projection]
   [app.main.smallpen.runtime :refer [home-notice
                                      local-team-id
                                      workspace-state]]
   [app.main.smallpen.session :as local-session]
   [app.main.store :as st]
   [app.util.i18n :as i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [clojure.string :as str]))

(defn- home-url
  []
  (let [home (js/URL. (.-href js/location))
        backend (.get (.-searchParams home) "smallpen-backend")
        package (.get (.-searchParams home) "smallpen-package")]
    (set! (.-hash home) "")
    (set! (.-search home) "?screen=smallpen-home")
    (when backend (.set (.-searchParams home) "smallpen-backend" backend))
    (when package (.set (.-searchParams home) "smallpen-package" package))
    home))

(defn- go-home-with-notice
  [notice]
  (reset! home-notice notice)
  ;; sessionStorage survives the same-tab navigation so Home renders the
  ;; notice regardless of which router transition mounts it first.
  (js/sessionStorage.setItem
   "smallpen-home-notice"
   (js/JSON.stringify (clj->js notice)))
  (let [home (home-url)]
    (let [target (.-href home)]
      (if (= target (.-href js/location))
        ;; Already on Home: the atom above is enough.
        nil
        ;; A full navigation also recovers a failed workspace bootstrap.
        (.replace js/location target)))))

(defn- key-text
  [k]
  (if (keyword? k) (subs (str k) 1) (str k)))

(defn- expand-design-system-refs
  "Merge the compact wire form (\"compact-1\", web-projection.mjs
  compactDesignSystemRefs) back into full component sample sources."
  [{:keys [componentAxes componentBindings] :as refs}]
  (if (not= "compact-1" (:format refs))
    refs
    (-> refs
        (dissoc :componentAxes :componentBindings :format)
        (update :componentSamples
                (fn [samples]
                  (mapv
                   (fn [{:keys [ownerPackageId sources] :as compact}]
                     (let [sample (-> compact
                                      (dissoc :ownerPackageId :sources)
                                      (assoc :axes (get componentAxes (keyword (:componentSetId compact)))))]
                       (assoc sample :sources
                              (into {}
                                    (map (fn [[k item]]
                                           (let [node-id (key-text k)]
                                             [k (cond-> {:kind "component-sample"
                                                         :componentId (:componentSetId sample)
                                                         :variantId (:variantId sample)
                                                         :ownerPackageId ownerPackageId
                                                         :nodeId (or (:nodeId item) node-id)
                                                         :displayNodeId node-id
                                                         :combinationId (:combinationId sample)
                                                         :combinationLabel (:combinationLabel sample)
                                                         :familyName (:familyName sample)
                                                         :selection (:selection sample)
                                                         :occurrencePath (when (:occurrence item) node-id)
                                                         :bindings (into {}
                                                                         (map (fn [[field index]]
                                                                                [field (nth componentBindings index)]))
                                                                         (:bindings item))}
                                                  (:allCombinations sample)
                                                  (assoc :allCombinations true)

                                                  (not (:occurrence item))
                                                  (assoc :overrideNodeId nil)

                                                  (and (:occurrence item) (some? (:overrideNodeId item)))
                                                  (assoc :overrideNodeId (:overrideNodeId item)))])))
                                    sources))))
                   samples))))))

(defn- with-design-system-refs
  "The Background serves the generated Design System page data on its own
  route; merge it into the snapshot the projection reads."
  [snapshot]
  (if (and (get-in snapshot [:runtime :designSystemRefsDeferred])
           (some? (get-in snapshot [:runtime :designSystemPage])))
    (-> (request (str "/v1/design-system-refs?revision="
                      (js/encodeURIComponent (str (:revision snapshot)))
                      "&locale="
                      (js/encodeURIComponent (str i18n/*current-locale*))))
        (.then (fn [{:keys [designSystemRefs designSystemPage]}]
                 (-> snapshot
                     (assoc-in [:runtime :designSystemRefs]
                               (expand-design-system-refs designSystemRefs))
                     (assoc-in [:runtime :designSystemTree] designSystemPage)))))
    (js/Promise.resolve snapshot)))

(defn workspace
  []
  (or @workspace-promise
      (let [pending (.then (request "/v1/workspace") with-design-system-refs)]
        (reset! workspace-promise pending)
        (.catch pending
                (fn [cause]
                  (when (identical? pending @workspace-promise)
                    (reset! workspace-promise nil))
                  (when (= :file_not_found (:code (ex-data cause)))
                    (go-home-with-notice
                     {:code "file_not_found"
                      :file-id (some-> (.-href js/location)
                                       (str/split #"[?#]" 2)
                                       (second)
                                       (js/URLSearchParams.)
                                       (.get "file-id"))}))
                  (when (= :file_identity_mismatch (:code (ex-data cause)))
                    ;; The backend refused to alias one locator to two file
                    ;; identities; never leak substitute content, surface the
                    ;; conflict on Home instead.
                    (go-home-with-notice
                     {:code "file_identity_mismatch"
                      :details (:details (ex-data cause))}))
                  (when (= :web_projection_failed (:code (ex-data cause)))
                    (let [details    (:details (ex-data cause))
                          cause-code (or (:causeCode details)
                                         "web_projection_failed")
                          cause-data (:causeDetails details)
                          object-id  (or (:instanceId cause-data)
                                         (:nodeId cause-data)
                                         (:componentId cause-data))
                          message   (str/join
                                     "\n"
                                     (remove nil?
                                             [(tr "smallpen.load.projection-failed")
                                              ""
                                              (tr "smallpen.load.location"
                                                  (str (:screenName details))
                                                  (str (:presentationName details)))
                                              (when object-id
                                                (tr "smallpen.load.object" (str object-id)))
                                              (tr "smallpen.load.error-code" (str cause-code))
                                              (tr "smallpen.load.error-message" (str (ex-message cause)))
                                              ""
                                              (tr "smallpen.load.file-unchanged")]))
                          home      (home-url)]
                      ;; A modal is intentional here: workspace initialization
                      ;; has failed, so a toast could disappear behind Penpot's
                      ;; loading surface. After acknowledgement, return to the
                      ;; SmallPen Home instead of leaving an endless spinner.
                      (js/alert message)
                      (.replace js/location (.-href home))))
                  ;; Callers receive the rejection through `pending`; this
                  ;; branch only reacts to it. Rethrowing here would reject
                  ;; the discarded `.catch` promise as an unhandled rejection.
                  nil))
        pending)))

(defn figma-paste
  "Figma's clipboard HTML as shapes to paste: {:objects :selected :losses}.
  The Background reads the layers (nothing is written); the App projects
  them with the Package's fonts and pastes them like copied shapes."
  [html]
  (-> (request "/v1/figma/paste" #js {:method "POST"
                                      :headers #js {"content-type" "text/html"}
                                      :body html})
      (.then (fn [{:keys [nodes rootIds nodeIds losses]}]
               (-> (workspace)
                   (.then (fn [snapshot]
                            (assoc (projection/project-fragment snapshot nodes rootIds nodeIds)
                                   :losses losses))))))))

(defn workspace-snapshot
  "Public handle to the memoized Package workspace snapshot promise
  (DSE-008). Rejects like the internal boot when the Package cannot load."
  []
  (workspace))

(defn snapshot-result
  [f]
  (->> (if (package-selector @workspace-state)
         (workspace)
         (-> (application-state)
             (.then
              (fn [{:keys [preferences]}]
                (local-session/home-snapshot preferences)))))
       (rx/from)
       (rx/map f)))

(defn- selected-file-state
  [id]
  {:file-id (str id)})

(defn- select-file!
  [id]
  (let [next-state (selected-file-state id)]
    (when (not= (:file-id next-state) (:file-id @workspace-state))
      (reset! workspace-promise nil)
      ;; 文件切换是完整的 Package 边界。旧修订、能力和会话都不能跨文件继承。
      (reset! workspace-state next-state))))

(defn project-file
  [snapshot id libraries]
  (let [project-id (-> snapshot :runtime :project uuid/parse)
        result     (projection/project-snapshot
                    snapshot
                    {:file-id id
                     :libraries libraries
                     :project-id project-id})]
    (:file result)))

(def history-cleared-key "smallpen-history-cleared")

(defn session-storage
  []
  (unchecked-get js/globalThis "sessionStorage"))

(defn- take-history-cleared-notice!
  "True once for the Package session whose history an external revision
  cleared."
  [session-id]
  (let [storage (session-storage)]
    (when (and (some? session-id)
               (some? storage)
               (= session-id (.getItem storage history-cleared-key)))
      (.removeItem storage history-cleared-key)
      true)))

(defn- stale-instances-notice
  "The Repair notice of a Package opened read-only. When the only Repair is
  Instances whose variant their Foundation renamed or deleted, the file
  still opens: say they show the closest variant until they are repaired."
  [status]
  (let [conflicts (:conflicts status)]
    (if (and (seq conflicts) (every? #(true? (:degraded %)) conflicts))
      (tr "smallpen.load.stale-instances" (count conflicts))
      (tr "smallpen.load.repair-read-only"))))

(defn- project-workspace-file
  [snapshot id]
  (let [project-id (-> snapshot :runtime :project uuid/parse)
        team-id    local-team-id
        libraries (or (:libraries snapshot) [])]
    (reset! workspace-state
            {:capabilities (:capabilities snapshot)
             :file-id (str id)
             :format-capabilities (:formatCapabilities snapshot)
             :library-snapshots
             (into {}
                   (map (fn [library]
                          [(get-in library [:runtime :file]) library]))
                   libraries)
             :package-session-id (:packageSessionId snapshot)
             :package-status (:packageStatus snapshot)
             :project-id project-id
             :revision (:revision snapshot)
             :team-id team-id})
    (when (:readOnly (:packageStatus snapshot))
      (st/emit! (dwc/set-workspace-read-only true))
      (st/emit!
       (ntf/show
        {:content (stale-instances-notice (:packageStatus snapshot))
         :level :error
         :timeout 30000
         :type :toast})))
    (when (take-history-cleared-notice! (:packageSessionId snapshot))
      (st/async-emit!
       (ntf/show
        {:content (tr "smallpen.external.history-cleared")
         :level :info
         :timeout 10000
         :type :toast})))
    (when (seq (:projectionErrors snapshot))
      (let [{:keys [code message]} (first (:projectionErrors snapshot))
            total (count (:projectionErrors snapshot))]
        (st/async-emit!
         (ntf/show
          {:content (tr "smallpen.load.projection-errors" total (str code) (str message))
           :level :error
           :timeout 12000
           :type :toast}))))
    (project-file snapshot id libraries)))

(defn open-workspace
  [{:keys [id]}]
  (select-file! id)
  (snapshot-result #(project-workspace-file % id)))

(defn open-viewer
  [{:keys [file-id]}]
  (select-file! file-id)
  (snapshot-result
   (fn [snapshot]
     (local-session/viewer-bundle
      snapshot
      (project-workspace-file snapshot file-id)))))

(defn current-revision
  "The Package revision the open workspace was projected from."
  []
  (:revision @workspace-state))
