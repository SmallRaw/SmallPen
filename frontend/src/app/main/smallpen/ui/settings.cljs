;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.ui.settings
  "SmallPen settings sidebar content (local preferences only)."
  (:require
   [app.main.router :as rt]
   [app.main.store :as st]
   [app.main.ui.ds.foundations.assets.icon :refer [icon*] :as i]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(def ^:private go-smallpen-home
  #(st/emit! (rt/nav :smallpen-home)))

(mf/defc sidebar-content*
  [{:keys [classes on-options]}]
  [:div {:class (:sidebar-content classes)}
   [:div {:class (:sidebar-content-section classes)}
    [:button {:class (:back-to-dashboard classes)
              :on-click go-smallpen-home}
     [:> icon* {:icon-id i/arrow-left
                :class (:arrow-icon classes)}]
     [:span {:class (:back-text classes)} (tr "smallpen.home.navigation")]]]

   [:hr {:class (:sidebar-separator classes)}]

   [:nav {:class (:sidebar-content-section classes)
          :aria-label (tr "labels.settings")}
    [:ul {:class (:sidebar-nav-settings classes)}
     [:li {:class (:settings-item classes)
           :on-click on-options
           :data-testid "settings-profile"}
      [:span {:class (:element-title classes)} (tr "labels.settings")]]]]])
