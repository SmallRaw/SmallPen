;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.backend
  (:require
   [app.main.data.notifications :as ntf]
   [app.main.smallpen.runtime :refer [backend-url workspace-state]]
   [app.main.store :as st]
   [app.util.i18n :refer [tr]]
   [clojure.string :as str]))

(defonce workspace-promise (atom nil))

;; The latest revisions this window's own writes produced.
(defonce own-revisions (atom []))

(defn endpoint
  [path]
  (str @backend-url path))

(defn package-selector
  [state]
  (cond
    (:file-id state) ["file-id" (:file-id state)]
    (:package-session-id state) ["package" (:package-session-id state)]
    :else nil))

(defn package-endpoint
  [path]
  (let [[selector value] (package-selector @workspace-state)]
    (str (endpoint path)
         (when selector
           (str (if (str/includes? path "?") "&" "?")
                selector
                "="
                (js/encodeURIComponent value))))))

(defn- response-json
  [response]
  (-> (.json response)
      (.then
       (fn [body]
         (let [value (js->clj body :keywordize-keys true)]
           (if (.-ok response)
             value
             (let [error (:error value)]
               (throw (ex-info (or (:message error) "SmallPen backend request failed")
                               {:type :smallpen-backend
                                :code (some-> (:code error) keyword)
                                :details (:details error)
                                :status (.-status response)})))))))))

(defn- native-files-call
  [method & args]
  (if-let [ready (unchecked-get js/globalThis "smallpenNativeFilesReady")]
    (.then ready (fn [module]
                   (.apply (unchecked-get module method) nil (to-array args))))
    (js/Promise.resolve nil)))

(defn local-directories
  []
  (-> (native-files-call "localDirectories")
      (.then #(js->clj % :keywordize-keys true))))

(defn open-local-directory!
  []
  ;; Call the picker directly in the button gesture, before any promise wait.
  (-> (.showDirectoryPicker js/window #js {:mode "readwrite"})
      (.then #(native-files-call "openDirectory" % @backend-url))
      (.then #(js->clj % :keywordize-keys true))))

(defn local-file-error
  [cause]
  (case (unchecked-get cause "code")
    "native_permission_required" (tr "smallpen.local.permission-required")
    "native_file_conflict" (tr "smallpen.local.file-conflict")
    "native_missing_manifest" (tr "smallpen.local.invalid-folder")
    "native_upload_limit" (tr "smallpen.local.folder-too-large")
    (or (ex-message cause) (tr "smallpen.local.save-failed"))))

(defn- sync-local-directory!
  [file-id & [revision]]
  (-> (native-files-call "syncPackage" file-id @backend-url
                         #js {:onCommit (fn []
                                          (when revision
                                            (swap! own-revisions #(->> (conj % revision) (take-last 64) vec))
                                            (when (= file-id (:file-id @workspace-state))
                                              (swap! workspace-state assoc :revision revision)
                                              (reset! workspace-promise nil))))})
      (.catch
       (fn [cause]
         (let [message (local-file-error cause)]
           (st/emit! (ntf/show {:content message :level :error :timeout nil}))
           (throw (ex-info message {:type :persistence
                                    :code :local-directory-save-failed}
                           cause)))))))

(defn request
  ([path]
   (request path nil))
  ([path options]
   (let [options (or options #js {})
         headers (js/Headers. (unchecked-get options "headers"))
         file-id (:file-id @workspace-state)]
     (when file-id
       (.set headers "x-smallpen-file" file-id))
     (when-let [session-id (:package-session-id @workspace-state)]
       (.set headers "x-smallpen-package" session-id))
     (unchecked-set options "headers" headers)
     (-> (if (and file-id (= path "/v1/workspace"))
           (sync-local-directory! file-id)
           (js/Promise.resolve nil))
         (.then (fn [_] (js/fetch (endpoint path) options)))
         (.then response-json)
         (.then (fn [value]
                  (if (and file-id (:revision value)
                           (= "POST" (unchecked-get options "method")))
                    ;; The service commit is durable even if browser writeback
                    ;; fails. Only a bound directory adopts it before the ack.
                    (-> (sync-local-directory! file-id (:revision value))
                        (.then (constantly value)))
                    value)))))))

(defn fetch-component-workbench
  [file-id themes component variant signal]
  (let [params (js/URLSearchParams.)]
    (.set params "file-id" (str file-id))
    (doseq [theme themes]
      (.append params "theme" theme))
    (when component
      (.set params "component" (:id component))
      (.set params "owner" (:packageId component)))
    (when variant
      (.set params "variant" (:id variant)))
    (-> (js/fetch (endpoint (str "/v1/ui/ds-workbench?" (.toString params)))
                  #js {:signal signal})
        (.then response-json))))

(defn application-state
  []
  (request "/v1/application"))

(defn open-package
  [locator]
  (-> (native-files-call "prepareOpen" locator @backend-url)
      (.then (fn [_] (js/fetch "/desktop/open-package"
                               #js {:method "POST"
                                    :headers #js {"content-type" "application/json"}
                                    :body (js/JSON.stringify #js {:locator locator})})))
      (.then response-json)))

(defn create-package
  [locator]
  (-> (js/fetch "/desktop/create-package"
                #js {:method "POST"
                     :headers #js {"content-type" "application/json"}
                     :body (js/JSON.stringify #js {:locator locator})})
      (.then response-json)))

(defn directory-upload-form
  [files]
  (let [form (js/FormData.)]
    (doseq [file files
            :when (not-any? #(str/starts-with? % ".")
                            (str/split (.-webkitRelativePath file) #"/"))]
      (.append form (.-webkitRelativePath file) file (.-name file)))
    form))

(defn import-package!
  [files]
  (-> (js/fetch "/packages/import"
                #js {:method "POST" :body (directory-upload-form files)})
      (.then response-json)))

(defn open-packages
  []
  (request "/v1/packages"))

(defn- json-value
  [value]
  (cond
    (uuid? value)
    (str value)

    (keyword? value)
    (name value)

    (map? value)
    (into {}
          (map (fn [[key item]]
                 [(if (keyword? key) (name key) (str key))
                  (json-value item)]))
          value)

    (set? value)
    (mapv json-value value)

    (sequential? value)
    (mapv json-value value)

    :else
    value))

(defn post-json
  [path value]
  (request path
           #js {:method "POST"
                :headers #js {"content-type" "application/json"}
                :body (js/JSON.stringify (clj->js (json-value value)))}))

(defn update-revision!
  [{:keys [revision]}]
  (when revision
    (swap! workspace-state assoc :revision revision)
    (reset! workspace-promise nil)))

(defn import-tokens!
  "Review (or, with :apply true, apply) a DTCG token document against the
  selected Package. Resolves to the Background's {diff warnings library ...}."
  [params]
  (post-json "/v1/tokens/import" params))
