;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.media
  (:require
   [app.common.data :as d]
   [app.common.uuid :as uuid]
   [app.main.smallpen.backend :refer [post-json request update-revision!]]
   [app.main.smallpen.sync :refer [local-media serialized-write]]
   [beicon.v2.core :as rx]))

(defn- media-upload-headers
  "HTTP header values must be ISO-8859-1, so a file name such as 截图.png
  would make fetch throw. The name travels percent-encoded and the
  Background decodes it."
  [content name]
  #js {"content-type" (.-type content)
       "x-smallpen-media-name" (js/encodeURIComponent (or name ""))})

(defn media-object
  "Penpot reads a file media object's ids as uuids; the Background answers
  them as JSON strings."
  [value]
  (reduce (fn [value key] (d/update-when value key uuid/parse*))
          (dissoc value :revision)
          [:id :file-id :media-id :thumbnail-id]))

(defn track-local-media
  "Remember an upload made for a shape (`:is-local`) until a saved change
  references it; see `remove-orphan-media`."
  [is-local media]
  (when (true? is-local)
    (swap! local-media conj (:id media)))
  media)

(defn upload-media
  [{:keys [content name is-local]}]
  (when-not (instance? js/Blob content)
    (throw (ex-info "SmallPen Media upload requires a Blob"
                    {:type :validation
                     :code :invalid-media-blob})))
  (->> (serialized-write
        #(request "/v1/media/import"
                  #js {:method "POST"
                       :headers (media-upload-headers content name)
                       :body content}))
       (rx/from)
       (rx/tap update-revision!)
       (rx/map media-object)
       (rx/map (partial track-local-media is-local))))

(defn upload-chunk
  [{:keys [content index session-id]}]
  (let [blob (first content)]
    (when-not (instance? js/Blob blob)
      (throw (ex-info "SmallPen chunk upload requires a Blob"
                      {:type :validation
                       :code :invalid-upload-chunk})))
    (->> (request (str "/v1/upload/session/" session-id "/chunk/" index)
                  #js {:method "POST"
                       :headers #js {"content-type" "application/octet-stream"}
                       :body blob})
         (rx/from))))

(defn font-command
  [path params]
  (->> (serialized-write #(post-json path params))
       (rx/from)
       (rx/tap update-revision!)))
