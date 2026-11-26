;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.runtime
  (:require
   [app.main.smallpen.session :as local-session]
   [clojure.string :as str]))

(defonce backend-url (atom nil))

(defonce workspace-state (atom nil))

;; SP-045/046: Home renders the last routing failure so an unusable deep link
;; returns to an actionable Home instead of a silent redirect or a stuck loader.
(defonce home-notice (atom nil))

(def local-team-id local-session/local-team-id)

(def default-capability-profile
  {:ai-chat false
   :comments false
   :mcp false
   :plugins false
   :presence false
   :realtime-collaboration false
   :remote-history false})

(def ^:private capability-fields
  {:ai-chat :aiChat
   :comments :comments
   :mcp :mcp
   :plugins :plugins
   :presence :presence
   :realtime-collaboration :realtimeCollaboration
   :remote-history :remoteHistory})

(defn enabled?
  []
  (some? @backend-url))

(defn derived-layout-options
  "Font measurement and layout reflow do not edit Package sources or sync components."
  [options]
  (cond-> (or options {})
    (enabled?)
    (assoc :save-undo? false :ignore-touched true
           :skip-component-sync? true :ignore-snap-pixel true
           :derived-layout? true)))

(defn desktop-runtime?
  ([]
   (desktop-runtime? (unchecked-get js/globalThis "smallpenRuntime")))
  ([runtime]
   (true? (some-> runtime (unchecked-get "desktop")))))

(defn desktop-action-url
  [action]
  (when-not (contains? #{"create" "open"} action)
    (throw (ex-info "Unsupported SmallPen Desktop action"
                    {:type :validation :action action})))
  (str "smallpen://" action))

(defn local-files-runtime?
  ([] (local-files-runtime? (unchecked-get js/globalThis "smallpenRuntime")))
  ([runtime] (true? (some-> runtime (unchecked-get "localFiles")))))

(defn choose-local-package!
  [action]
  (if-let [ready (unchecked-get js/globalThis "smallpenLocalFilesReady")]
    (-> ready
        (.then (fn [module] ((unchecked-get module "choosePackage") action)))
        (.then #(js->clj % :keywordize-keys true)))
    (js/Promise.reject (js/Error. "Local file service is unavailable"))))

(defn request-desktop-action!
  [action]
  (set! (.-href js/location) (desktop-action-url action)))

(defn capability-enabled?
  [capability]
  (if-not (enabled?)
    true
    (let [field (get capability-fields capability)]
      (if field
        (true? (get-in @workspace-state [:capabilities field]
                       (get default-capability-profile capability)))
        false))))

(defn native-directory-supported?
  []
  (and (not (desktop-runtime?))
       (not (local-files-runtime?))
       (true? (unchecked-get js/globalThis "isSecureContext"))
       (fn? (unchecked-get js/globalThis "showDirectoryPicker"))
       (some? (unchecked-get js/globalThis "smallpenNativeFilesReady"))))

(defn runtime-options
  "Only the SmallPen web host injects `smallpenRuntime`. Without it this
  bundle is an ordinary Penpot deployment and the URL parameters are
  ignored, so a crafted link cannot switch it into SmallPen mode."
  ([href]
   (runtime-options href (unchecked-get js/globalThis "smallpenRuntime")))
  ([href runtime]
   (if-not runtime
     {}
     (let [url              (js/URL. href)
           parameters       (.-searchParams url)
           route-query      (some-> (.-hash url)
                                    (str/split #"\?" 2)
                                    (second))
           route-parameters (js/URLSearchParams. (or route-query ""))
           backend          (some-> (or (unchecked-get runtime "backendUrl")
                                        (.get parameters "smallpen-backend"))
                                    (str/replace #"/$" ""))
           package          (or (unchecked-get runtime "packageSessionId")
                                (.get parameters "smallpen-package"))
           file-id          (or (.get parameters "file-id")
                                (.get route-parameters "file-id"))]
       (cond-> {}
         (seq backend) (assoc :backend-url backend)
         (seq package) (assoc :package-session-id package)
         (seq file-id) (assoc :file-id file-id))))))

(defn design-system-route?
  "The Workbench page reuses the SmallPen runtime (backend URL, events) but
  must not trigger the editor workspace projection."
  []
  (or (= "smallpen-design-system"
         (.get (js/URLSearchParams. (.-search js/location)) "screen"))
      (str/starts-with? (.-hash js/location) "#/design-system")))
