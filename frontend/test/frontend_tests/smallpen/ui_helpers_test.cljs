;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns frontend-tests.smallpen.ui-helpers-test
  (:require
   [app.main.smallpen.ui.assets :as sp-assets]
   [app.main.smallpen.ui.color-inputs-data :as color-inputs-data]
   [app.main.ui.workspace.tokens.management.forms.controls.utils :as controls-utils]
   [cljs.test :as t :include-macros true]))

(t/deftest assets-filter-offers-graphics-instead-of-colors
  (let [handler identity
        options [{:name "All" :id "all" :handler handler}
                 {:name "Components" :id "components" :handler handler}
                 {:name "Colors" :id "colors" :handler handler}
                 {:name "Typographies" :id "typographies" :handler handler}]
        result  (sp-assets/section-filter-options options)]
    (t/is (= ["all" "components" "graphics" "typographies"] (mapv :id result)))
    (t/is (every? #(= handler (:handler %)) result))))

(t/deftest token-dropdown-options-stay-upstream-and-color-swatch-is-opt-in
  (let [options @(controls-utils/get-token-dropdown-options
                  {:color [{:id "c1" :name "color.brand" :type :color
                            :value "#7c4dff" :resolved-value "#7c4dff"}]}
                  "")
        token   (some #(when (= :token (:type %)) %) options)]
    (t/is (nil? (:token-type token)))
    (t/is (= :color (->> (color-inputs-data/color-dropdown-options options)
                         (some #(when (= :token (:type %)) %))
                         :token-type)))))
