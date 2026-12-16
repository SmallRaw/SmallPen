;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.routing
  "SmallPen routing: every route keeps the local Package connection and
  workspace URLs omit the synthetic local team id."
  (:require
   [app.common.data :as d]
   [app.common.uri :as u]
   [app.main.router :as rt]
   [app.main.smallpen :as smallpen]
   [app.util.globals :as globals]
   [cuerdas.core :as str]))

(def ^:private connection-params
  [:smallpen-backend :smallpen-package])

(defn- current-connection-params
  []
  (-> (or (some-> globals/location .-search (str/replace #"^\?" "")) "")
      (u/query-string->map)
      (select-keys connection-params)))

(defn route-params
  [id params]
  (cond-> (merge (current-connection-params) params)
    (= id :workspace) (dissoc :team-id)))

(defn redirect
  "Return the event that replaces navigating to `match`, or nil. SmallPen
  has no dashboard: a missing screen or a dashboard route opens Home, and
  SmallPen screens do not exist outside SmallPen."
  [match query-params]
  (let [screen (get-in match [:data :name])]
    (cond
      (and (smallpen/enabled?)
           (or (nil? (rt/get-query-param query-params :screen))
               (some-> screen name (str/starts-with? "dashboard"))))
      (rt/nav :smallpen-home)

      (and (= :smallpen-home screen)
           (not (smallpen/enabled?)))
      (rt/assign-exception {:type :not-found}))))

(defn viewer-frame-nav
  "SmallPen interactions may target a board on another page: return the
  viewer navigation to that page and board, or nil. Penpot keeps
  `go-to-frame` inside the current page."
  [state frame-id]
  (when (smallpen/enabled?)
    (some (fn [[page-id page]]
            (when-some [index (d/index-of-pred (:frames page) #(= (:id %) frame-id))]
              (rt/nav :viewer (assoc (dissoc (rt/get-params state) :frame-id)
                                     :page-id page-id
                                     :index index))))
          (get-in state [:viewer :pages]))))

(defn install!
  "Install the SmallPen route adapter; a no-op outside SmallPen."
  []
  (when (smallpen/enabled?)
    (rt/set-params-adapter! route-params)))
