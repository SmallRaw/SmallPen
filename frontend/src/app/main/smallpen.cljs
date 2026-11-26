;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen
  "Entry point of the SmallPen runtime. Callers outside SmallPen require
  only this namespace; the implementation lives in `app.main.smallpen.*`."
  (:require
   [app.config :as cf]
   [app.main.smallpen.backend :as sp-backend]
   [app.main.smallpen.media :as sp-media]
   [app.main.smallpen.rpc]
   [app.main.smallpen.runtime :as sp-runtime]
   [app.main.smallpen.sync :as sp-sync]
   [app.main.smallpen.workspace :as sp-workspace]))

(def home-notice sp-runtime/home-notice)
(def local-team-id sp-runtime/local-team-id)
(def default-capability-profile sp-runtime/default-capability-profile)

;; Delegates at call time, so redefining `app.main.smallpen.runtime/enabled?`
;; also reaches the callers of this var.
(defn enabled?
  []
  (sp-runtime/enabled?))

(def derived-layout-options sp-runtime/derived-layout-options)
(def desktop-runtime? sp-runtime/desktop-runtime?)
(def desktop-action-url sp-runtime/desktop-action-url)
(def local-files-runtime? sp-runtime/local-files-runtime?)
(def choose-local-package! sp-runtime/choose-local-package!)
(def request-desktop-action! sp-runtime/request-desktop-action!)
(def capability-enabled? sp-runtime/capability-enabled?)
(def native-directory-supported? sp-runtime/native-directory-supported?)
(def runtime-options sp-runtime/runtime-options)

(def local-directories sp-backend/local-directories)
(def open-local-directory! sp-backend/open-local-directory!)
(def local-file-error sp-backend/local-file-error)
(def fetch-component-workbench sp-backend/fetch-component-workbench)
(def application-state sp-backend/application-state)
(def open-package sp-backend/open-package)
(def create-package sp-backend/create-package)
(def directory-upload-form sp-backend/directory-upload-form)
(def import-package! sp-backend/import-package!)
(def open-packages sp-backend/open-packages)
(def import-tokens! sp-backend/import-tokens!)

(def figma-paste sp-workspace/figma-paste)
(def workspace-snapshot sp-workspace/workspace-snapshot)
(def current-revision sp-workspace/current-revision)

(def generated-page? sp-sync/generated-page?)
(def unmeasured-text? sp-sync/unmeasured-text?)
(def save-acknowledgement sp-sync/save-acknowledgement)
(def with-layout-offsets sp-sync/with-layout-offsets)
(def save-changes sp-sync/save-changes)
(def reload-after-external-write! sp-sync/reload-after-external-write!)
(def persist-pending-edits! sp-sync/persist-pending-edits!)

(def media-object sp-media/media-object)

(defn init!
  []
  (let [options            (sp-runtime/runtime-options (.-href js/location))
        backend            (:backend-url options)
        file-id            (:file-id options)
        package-session-id (:package-session-id options)]
    (when backend
      (reset! sp-runtime/backend-url backend)
      (reset! sp-sync/external-reconciliation? false)
      (reset! sp-runtime/workspace-state
              (cond-> {}
                file-id (assoc :file-id file-id)
                package-session-id (assoc :package-session-id package-session-id)))
      (cf/set-file-media-resolver!
       (fn [{:keys [id]} thumbnail?]
         (sp-backend/package-endpoint
          (str "/v1/media/" id (when thumbnail? "/thumbnail")))))
      (cf/set-font-asset-resolver!
       (fn [id]
         (sp-backend/package-endpoint (str "/v1/font/" id))))
      (reset! sp-backend/workspace-promise nil)
      (when (and (or file-id package-session-id)
                 (not (sp-runtime/design-system-route?)))
        (sp-workspace/workspace))
      (sp-sync/start-events!))))
