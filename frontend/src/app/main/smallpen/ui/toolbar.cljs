;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.ui.toolbar
  "SmallPen entries of the workspace top toolbar."
  (:require
   [app.main.data.workspace :as dw]
   [app.main.smallpen :as smallpen]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(mf/defc component-preview-button*
  [{:keys [class]}]
  (when (smallpen/enabled?)
    [:li {:class class}
     [:> icon-button* {:variant "ghost"
                       :tooltip-placement "bottom"
                       :aria-label (tr "smallpen.preview.title")
                       :data-testid "smallpen-component-preview-toolbar-button"
                       :icon i/component
                       :on-click #(st/emit! (dw/toggle-layout-flag :smallpen-component-preview :force? true))}]]))
