;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.clipboard
  "SmallPen Figma clipboard paste integration."
  (:require
   [app.common.data :as d]
   [app.common.data.macros :as dm]
   [app.common.files.helpers :as cfh]
   [app.common.geom.point :as gpt]
   [app.common.geom.rect :as grc]
   [app.common.uuid :as uuid]
   [app.main.data.helpers :as dsh]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.selection :as dws]
   [app.main.smallpen :as smallpen]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [cuerdas.core :as str]
   [potok.v2.core :as ptk]))

(defn- figma-paste-target
  "The page board Figma layers go into when nothing is selected: the one in
  the middle of the view, else the first. A SmallPen page has one root, so
  layers pasted beside the boards would have no page."
  [state]
  (let [objects (dsh/lookup-page-objects state)
        boards  (->> (dm/get-in objects [uuid/zero :shapes])
                     (map (d/getf objects))
                     (filter cfh/frame-shape?))
        vbox    (dm/get-in state [:workspace-local :vbox])
        center  (when vbox
                  (gpt/point (+ (:x vbox) (/ (:width vbox) 2))
                             (+ (:y vbox) (/ (:height vbox) 2))))]
    (or (when center (d/seek #(grc/contains-point? (:selrect %) center) boards))
        (first boards))))

(defn paste-figma
  "Layers copied in Figma, pasted as plain layers for reference: the
  Background reads them into SmallPen layers and says what did not come
  across (components, images, vectors, unknown fonts)."
  [html in-viewport? paste-shapes]
  (ptk/reify ::paste-figma
    ptk/WatchEvent
    (watch [_ state _]
      (->> (rx/from (smallpen/figma-paste html))
           (rx/mapcat
            (fn [{:keys [objects selected losses]}]
              (rx/concat
               (when (empty? (dsh/lookup-selected state))
                 (when-let [target (figma-paste-target state)]
                   (rx/of (dws/select-shape (:id target)))))
               (rx/of (paste-shapes {:type :copied-shapes
                                     :file-id (:current-file-id state)
                                     :objects objects
                                     :selected selected
                                     :images []
                                     :in-viewport in-viewport?}))
               (when (seq losses)
                 (rx/of (ntf/show {:content (tr "workspace.clipboard.figma-partial"
                                                (str/join " · " (map :message losses)))
                                   :type :toast
                                   :level :info
                                   :timeout 10000}))))))
           (rx/catch (fn [cause]
                       (rx/of (ntf/show {:content (tr "workspace.clipboard.figma-failed" (ex-message cause))
                                         :type :toast
                                         :level :error
                                         :timeout 8000}))))))))
