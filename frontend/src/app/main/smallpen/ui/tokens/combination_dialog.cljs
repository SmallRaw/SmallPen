;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.combination-dialog
  (:require-macros [app.main.style :as stl])
  (:require
   [app.main.ui.ds.controls.select :refer [select*]]
   [app.main.ui.ds.layout.modal :refer [modal-content* modal-header* modal*]]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(mf/defc combination-dialog*
  [{:keys [axes show on-change on-close]}]
  [:> modal* {:class (stl/css :combination-dialog)
              :is-open show
              :on-open-change #(when-not % (on-close))
              :size "small"}
   [:> modal-header* {:title (tr "workspace.tokens.matrix.current-combination")}]
   [:> modal-content* {:class (stl/css :combination-dialog-content)}
    [:div {:class (stl/css :combination-dialog-list)}
     (for [{:keys [id name variants] :as axis} axes
           :let [active-variant (or (some #(when (:active? %) %) variants)
                                    (first variants))
                 options (mapv (fn [variant]
                                 {:id (str (:id variant))
                                  :label (:name variant)})
                               variants)]]
       [:div {:key (str "combination-" id)
              :class (stl/css :combination-dialog-row)}
        [:span {:class (stl/css :combination-dialog-domain)} name]
        [:> select* {:options options
                     :default-selected (some-> active-variant :id str)
                     :wrapper-class (stl/css :combination-dialog-select)
                     :is-in-modal true
                     :aria-label (tr "workspace.tokens.matrix.current-domain" name)
                     :on-change #(on-change % axis)}]])]]])
