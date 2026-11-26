;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.rpc
  (:require
   [app.common.uuid :as uuid]
   [app.main.repo :as rp]
   [app.main.smallpen.backend :refer [post-json workspace-promise]]
   [app.main.smallpen.media :refer [font-command
                                    media-object
                                    track-local-media
                                    upload-chunk
                                    upload-media]]
   [app.main.smallpen.runtime :refer [enabled? workspace-state]]
   [app.main.smallpen.session :as local-session]
   [app.main.smallpen.sync :refer [commit-workspace]]
   [app.main.smallpen.workspace :refer [open-viewer
                                        open-workspace
                                        project-file
                                        snapshot-result
                                        workspace]]
   [beicon.v2.core :as rx]))

(def ^:private default-command
  (get-method rp/cmd! :default))

(def ^:private fallback-commands
  (into {}
        (map (fn [id]
               [id (or (get-method rp/cmd! id) default-command)]))
        [:get-profile
         :get-environment-data
         :update-profile-props
         :update-profile
         :get-teams
         :get-team
         :get-team-members
         :get-font-variants
         :create-upload-session
         :upload-chunk
         :assemble-file-media-object
         :create-font-variant
         :update-font
         :delete-font
         :delete-font-variant
         :get-subscription-usage
         :get-file
         :get-view-only-bundle
         :update-file
         :upload-file-media-object
         :get-file-object-thumbnails
         :create-file-object-thumbnail
         :delete-file-object-thumbnails
         :get-file-libraries
         :get-comment-threads
         :get-profiles-for-file-comments
         :get-project
         :get-file-snapshots]))

(defn- fallback-command
  [id params]
  ((get fallback-commands id default-command) id params))

(defn- empty-result
  []
  (rx/of []))

(defmethod rp/cmd! :get-profile
  [id params]
  (if (enabled?)
    (snapshot-result local-session/profile)
    (fallback-command id params)))

(defmethod rp/cmd! :get-environment-data
  [id params]
  (if (enabled?)
    ;; SmallPen is a local Package workspace. Returning no remote feature flags
    ;; keeps Penpot's official instrumentation lifecycle intact while preventing
    ;; it from starting telemetry/audit collection against a nonexistent server.
    ;; A failed request would make Penpot fall back to telemetry instead.
    (rx/of {:deployment "selfhost" :flags #{}})
    (fallback-command id params)))

(def ^:private satisfied-profile-props
  "First-run markers Penpot writes on its own. The local profile already
  reports every one of them as done, so there is nothing to persist."
  #{:onboarding-questions
    :onboarding-questions-answered
    :onboarding-team-id
    :onboarding-viewed
    :release-notes-viewed
    :v2-info-shown
    :workspace-visited})

(defn- unsupported-profile-props
  [props]
  (->> (keys props)
       (remove #(or (= :renderer %)
                    (contains? satisfied-profile-props %)))
       (sort)
       (seq)))

(defmethod rp/cmd! :update-profile-props
  [id params]
  (if (enabled?)
    (let [props (:props params)]
      (if-let [unsupported (unsupported-profile-props props)]
        (rx/throw (ex-info "SmallPen cannot store these profile properties"
                           {:type :restriction
                            :code :smallpen-unsupported-profile-props
                            :props (vec unsupported)}))
        (if-let [renderer (:renderer props)]
          (->> (post-json "/v1/preferences" {:renderer renderer})
               (rx/from)
               (rx/tap #(reset! workspace-promise nil)))
          (rx/of nil))))
    (fallback-command id params)))

(defmethod rp/cmd! :update-profile
  [id params]
  (if (enabled?)
    (->> (-> (post-json "/v1/preferences"
                        {:language (or (:lang params) "")
                         :theme (or (:theme params) "dark")})
             (.then
              (fn [{:keys [preferences]}]
                (-> (workspace)
                    (.then
                     (fn [snapshot]
                       (local-session/profile
                        (assoc snapshot :preferences preferences))))))))
         (rx/from))
    (fallback-command id params)))

(defmethod rp/cmd! :get-teams
  [id params]
  (if (enabled?)
    (snapshot-result #(vector (local-session/team %)))
    (fallback-command id params)))

(defmethod rp/cmd! :get-team
  [id params]
  (if (enabled?)
    (snapshot-result local-session/team)
    (fallback-command id params)))

(defmethod rp/cmd! :get-team-members
  [id params]
  (if (enabled?)
    (snapshot-result #(vector (local-session/member %)))
    (fallback-command id params)))

(defmethod rp/cmd! :get-font-variants
  [id params]
  (if (enabled?)
    (snapshot-result local-session/font-variants)
    (fallback-command id params)))

(defmethod rp/cmd! :create-upload-session
  [id params]
  (if (enabled?)
    (->> (post-json "/v1/upload/session" params)
         (rx/from))
    (fallback-command id params)))

(defmethod rp/cmd! :upload-chunk
  [id params]
  (if (enabled?)
    (upload-chunk params)
    (fallback-command id params)))

(defmethod rp/cmd! :assemble-file-media-object
  [id params]
  (if (enabled?)
    (->> (font-command "/v1/media/assemble" params)
         (rx/map media-object)
         (rx/map (partial track-local-media (:is-local params))))
    (fallback-command id params)))

(defmethod rp/cmd! :create-font-variant
  [id params]
  (if (enabled?)
    (->> (font-command "/v1/font/variant" params)
         (rx/map #(dissoc % :revision)))
    (fallback-command id params)))

(defmethod rp/cmd! :update-font
  [id params]
  (if (enabled?)
    (font-command "/v1/font/update" params)
    (fallback-command id params)))

(defmethod rp/cmd! :delete-font
  [id params]
  (if (enabled?)
    (font-command "/v1/font/delete" params)
    (fallback-command id params)))

(defmethod rp/cmd! :delete-font-variant
  [id params]
  (if (enabled?)
    (font-command "/v1/font/variant/delete" params)
    (fallback-command id params)))

(defmethod rp/cmd! :get-subscription-usage
  [id params]
  (if (enabled?)
    (rx/of {:editors 1})
    (fallback-command id params)))

(defmethod rp/cmd! :get-file
  [id params]
  (if (enabled?)
    ;; A different file id on the same page is a Package switch: known Library
    ;; snapshots project directly, anything else opens that Package. Falling
    ;; back to the library path first is what broke warm switching (the newly
    ;; created Package is not a Library snapshot yet).
    (or (when-let [snapshot (get-in @workspace-state
                                    [:library-snapshots (str (:id params))])]
          (rx/of (project-file snapshot
                               (uuid/parse (str (:id params)))
                               (vals (:library-snapshots @workspace-state)))))
        (open-workspace params))
    (fallback-command id params)))

(defmethod rp/cmd! :get-view-only-bundle
  [id params]
  (if (enabled?)
    (open-viewer params)
    (fallback-command id params)))

(defmethod rp/cmd! :update-file
  [id params]
  (if (enabled?)
    (commit-workspace params)
    (fallback-command id params)))

(defmethod rp/cmd! :upload-file-media-object
  [id params]
  (if (enabled?)
    (upload-media params)
    (fallback-command id params)))

(defmethod rp/cmd! :get-file-object-thumbnails
  [id params]
  (if (enabled?)
    (rx/of {})
    (fallback-command id params)))

(defmethod rp/cmd! :create-file-object-thumbnail
  [id params]
  (if (enabled?)
    (rx/of {})
    (fallback-command id params)))

(defmethod rp/cmd! :delete-file-object-thumbnails
  [id params]
  (if (enabled?)
    (rx/of {})
    (fallback-command id params)))

(defmethod rp/cmd! :get-file-libraries
  [id params]
  (if (enabled?)
    (->> (workspace)
         (rx/from)
         (rx/map
          (fn [snapshot]
            (mapv (fn [library]
                    {:id (-> library :runtime :file uuid/parse)
                     :is-indirect false
                     :name (get-in library [:manifest :name])})
                  (:libraries snapshot)))))
    (fallback-command id params)))

(defmethod rp/cmd! :get-comment-threads
  [id params]
  (if (enabled?)
    (empty-result)
    (fallback-command id params)))

(defmethod rp/cmd! :get-profiles-for-file-comments
  [id params]
  (if (enabled?)
    (empty-result)
    (fallback-command id params)))

(defmethod rp/cmd! :get-project
  [id params]
  (if (enabled?)
    (snapshot-result local-session/project)
    (fallback-command id params)))

(defmethod rp/cmd! :get-file-snapshots
  [id params]
  (if (enabled?)
    (empty-result)
    (fallback-command id params)))
