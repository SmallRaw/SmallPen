;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.matrix-rename
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.types.tokens-lib :as ctob]
   [app.main.data.workspace.tokens.library-edit :as dwtl]
   [app.main.smallpen.token-matrix :as sptm]
   [app.main.smallpen.ui.tokens.matrix-popover :refer [popover-viewport-gap]]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [clojure.string :as str]
   [rumext.v2 :as mf]))

(def ^:private rename-popover-width 284)
(def ^:private rename-popover-height 284)

(mf/defc rename-popover*
  [{:keys [target position value description error on-change
           on-description-change on-close on-save]}]
  (when target
    [:div {:class (stl/css :rename-popover-layer)
           :on-pointer-down (fn [event]
                              (dom/prevent-default event)
                              (on-close))}
     [:form {:class (stl/css :rename-popover)
             :style #js {:left (str (:left position) "px")
                         :top (str (:top position) "px")}
             :aria-labelledby "token-matrix-rename-title"
             :on-pointer-down dom/stop-propagation
             :on-key-down (fn [event]
                            (when (= (.-key event) "Escape")
                              (dom/prevent-default event)
                              (on-close)))
             :on-submit on-save}
      [:h2 {:id "token-matrix-rename-title"
            :class (stl/css :popover-title)}
       (case (:kind target)
         :axis (tr "workspace.tokens.matrix.rename-axis")
         :variant (tr "workspace.tokens.matrix.rename-variant")
         :new-axis (tr "workspace.tokens.matrix.add-axis")
         :token (tr "workspace.tokens.matrix.rename-token"))]
      (when (= :token (:kind target))
        (let [token-target (:target target)]
          [:div {:class (stl/css :rename-token-context)}
           [:span {:class (stl/css :rename-token-type)} (:type-title token-target)]
           [:span (:axis-name token-target)]]))
      [:label {:class (stl/css :field-label)
               :for "token-matrix-rename"}
       (tr "workspace.tokens.matrix.name")]
      [:input {:id "token-matrix-rename"
               :class (stl/css-case :text-input true
                                    :rename-input true
                                    :input-error (some? error))
               :value value
               :auto-focus true
               :on-change on-change}]
      (when (= :token (:kind target))
        [:*
         [:label {:class (stl/css :field-label)
                  :for "token-matrix-description"}
          (tr "workspace.tokens.token-description")]
         [:textarea {:id "token-matrix-description"
                     :class (stl/css :text-input :description-input)
                     :value description
                     :max-length 2048
                     :rows 3
                     :on-change on-description-change}]])
      (when error
        [:div {:class (stl/css :field-error)} error])
      [:div {:class (stl/css :popover-actions)}
       [:> button* {:type "button"
                    :variant "secondary"
                    :on-click on-close}
        (tr "labels.cancel")]
       [:> button* {:type "button"
                    :variant "primary"
                    :on-click on-save
                    :disabled (str/blank? value)}
        (tr "labels.save")]]]]))

(defn use-rename
  "Rename state of the matrix. `on-open` runs before the popover opens, and
  `on-axis-change` receives the domain name a rename selects."
  [tokens-lib axes active-axis on-open on-axis-change]
  (let [rename-target*      (mf/use-state nil)
        rename-value*       (mf/use-state "")
        rename-description* (mf/use-state "")
        rename-error*       (mf/use-state nil)

        open-rename
        (mf/use-fn
         (mf/deps on-open)
         (fn [event kind target]
           (dom/prevent-default event)
           (dom/stop-propagation event)
           (on-open)
           (reset! rename-error* nil)
           (reset! rename-value* (:name target))
           (reset! rename-description* (or (:description target) ""))
           (let [rect (.getBoundingClientRect (dom/get-current-target event))
                 max-left (max popover-viewport-gap
                               (- (.-innerWidth js/window)
                                  rename-popover-width
                                  popover-viewport-gap))
                 left (-> (.-left rect)
                          (max popover-viewport-gap)
                          (min max-left))
                 below (+ (.-bottom rect) 4)
                 above (- (.-top rect) rename-popover-height 4)
                 top (if (<= (+ below rename-popover-height)
                             (- (.-innerHeight js/window) popover-viewport-gap))
                       below
                       (max popover-viewport-gap above))]
             (reset! rename-target* {:kind kind
                                     :target target
                                     :position {:left left :top top}}))))

        close-rename
        (mf/use-fn
         (fn []
           (reset! rename-target* nil)
           (reset! rename-error* nil)))

        save-rename
        (mf/use-fn
         (mf/deps tokens-lib
                  axes
                  active-axis
                  rename-target*
                  rename-value*
                  rename-description*
                  on-axis-change)
         (fn [event]
           (dom/prevent-default event)
           (let [{:keys [kind target]} @rename-target*
                 new-name (str/trim @rename-value*)
                 new-description (str/trim @rename-description*)
                 name-changed? (not= new-name (:name target))
                 description-changed? (not= new-description (:description target))
                 conflicts?
                 (case kind
                   :axis
                   (some #(and (not= (:id %) (:id target))
                               (= (:name %) new-name))
                         axes)

                   :new-axis
                   (some #(= (:name %) new-name) axes)

                   :variant
                   (some #(and (not= (:id %) (:id target))
                               (= (:name %) new-name))
                         (:variants active-axis))

                   :token
                   (some (fn [{:keys [set-id token]}]
                           (when-let [existing (get (ctob/get-tokens tokens-lib set-id)
                                                    new-name)]
                             (not= (ctob/get-id existing) (ctob/get-id token))))
                         (:definitions target))

                   false)]
             (cond
               (str/blank? new-name)
               (reset! rename-error* (tr "workspace.tokens.matrix.rename-empty"))

               (and (contains? #{:axis :variant :new-axis} kind)
                    (str/includes? new-name "/"))
               (reset! rename-error* (tr "workspace.tokens.matrix.rename-separator"))

               conflicts?
               (reset! rename-error* (tr "workspace.tokens.matrix.rename-conflict"))

               (and (= kind :token)
                    (not name-changed?)
                    (not description-changed?))
               (close-rename)

               (= kind :axis)
               (do
                 (st/emit! (sptm/rename-token-matrix-domain
                            (:path target)
                            new-name))
                 (on-axis-change new-name)
                 (close-rename))

               (= kind :variant)
               (do
                 (st/emit! (sptm/rename-token-matrix-variant
                            (:name active-axis)
                            (:set-id target)
                            new-name))
                 (close-rename))

               (= kind :new-axis)
               (do
                 (st/emit! (sptm/create-token-matrix-domain new-name))
                 (on-axis-change new-name)
                 (close-rename))

               (= kind :token)
               (do
                 (when name-changed?
                   (st/emit! (dwtl/toggle-nested-token-path (:type target) new-name)))
                 (st/emit! (sptm/update-token-matrix-row
                            (:definitions target)
                            {:name new-name
                             :description new-description}))
                 (close-rename))))))]
    {:rename-target* rename-target*
     :rename-value* rename-value*
     :rename-description* rename-description*
     :rename-error* rename-error*
     :open-rename open-rename
     :close-rename close-rename
     :save-rename save-rename}))
