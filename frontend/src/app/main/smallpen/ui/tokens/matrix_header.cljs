;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.matrix-header
  (:require-macros [app.main.style :as stl])
  (:require
   [app.main.data.modal :as modal]
   [app.main.data.workspace.tokens.application :as dwta]
   [app.main.smallpen :as smallpen]
   [app.main.smallpen.token-matrix :as sptm]
   [app.main.smallpen.ui.tokens.matrix-data :as matrix-data]
   [app.main.smallpen.ui.tokens.matrix-popover :refer [popover-viewport-gap]]
   [app.main.store :as st]
   [app.main.ui.components.dropdown-menu :refer [dropdown-menu*
                                                 dropdown-menu-item*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.hooks :as hooks]
   [app.main.ui.workspace.tokens.management.group :as group]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(defn grid-style
  [variant-count]
  #js {"--variant-count" variant-count})

(mf/defc axis-bar*
  [{:keys [axes active-axis axis-menu can-edit expanded show-expand-action
           on-select-axis on-axis-menu-change on-rename
           on-open-combination on-toggle-expanded on-close]}]
  (let [dragged*            (mf/use-ref nil)
        groups              (mapv :id (remove :root? axes))
        axis-menu-position* (mf/use-state nil)
        popup-container     (hooks/use-portal-container :popup)

        toggle-axis-menu
        (mf/use-fn
         (mf/deps axis-menu on-axis-menu-change)
         (fn [event id]
           (dom/prevent-default event)
           (dom/stop-propagation event)
           (let [rect (.getBoundingClientRect (dom/get-current-target event))]
             (reset! axis-menu-position*
                     {:left (max popover-viewport-gap
                                 (min (.-left rect) (- (.-innerWidth js/window) 200)))
                      :top (+ (.-bottom rect) popover-viewport-gap)})
             (on-axis-menu-change (when-not (= axis-menu id) id)))))

        open-add-axis
        (mf/use-fn
         (mf/deps axes on-select-axis)
         (fn [event]
           (dom/prevent-default event)
           (dom/stop-propagation event)
           (let [name (matrix-data/next-theme-name axes)]
             (st/emit! (sptm/create-token-matrix-domain name))
             (on-select-axis name))))

        confirm-delete-axis
        (mf/use-fn
         (mf/deps on-axis-menu-change)
         (fn [axis]
           (on-axis-menu-change nil)
           (st/emit!
            (modal/show {:type :confirm
                         :title (tr "workspace.tokens.matrix.delete-axis")
                         :message (tr "workspace.tokens.matrix.delete-axis-message" (:name axis))
                         :accept-label (tr "labels.delete")
                         :on-accept #(st/emit!
                                      (sptm/delete-token-matrix-domain
                                       (:path axis)))}))))]

    [:header {:class (stl/css-case :axis-bar true
                                   :axis-bar-expanded expanded)}
     [:nav {:class (stl/css :axis-tabs)
            :on-scroll #(on-axis-menu-change nil)
            :aria-label (tr "workspace.tokens.matrix.axes")}
      (for [{:keys [id name] :as axis} axes
            :let [editable-axis? (and can-edit (not (:root? axis)))]]
        [:div {:key (str id)
               :class (stl/css :axis-tab-wrapper)
               :draggable (boolean editable-axis?)
               :title (when editable-axis? (tr "smallpen.tokens.priority"))
               :on-drag-start (when editable-axis?
                                (fn [event]
                                  (mf/set-ref-val! dragged* id)
                                  (.setData (.-dataTransfer event) "text/plain" name)))
               :on-drag-end #(mf/set-ref-val! dragged* nil)
               :on-drag-over (when editable-axis?
                               (fn [event]
                                 (when (mf/ref-val dragged*) (dom/prevent-default event))))
               :on-drop (when editable-axis?
                          (fn [event]
                            (when-let [source (mf/ref-val dragged*)]
                              (dom/prevent-default event)
                              (dom/stop-propagation event)
                              (st/emit! (sptm/move-domain groups source id))
                              (mf/set-ref-val! dragged* nil))))
               :on-context-menu (when editable-axis?
                                  (fn [event]
                                    (dom/prevent-default event)
                                    (on-select-axis id)
                                    (toggle-axis-menu event id)))}
         [:button {:type "button"
                   :class (stl/css-case :axis-tab true
                                        :axis-tab-active (= (:id active-axis) id))
                   :on-click #(on-select-axis id)}
          [:span name]
          (when editable-axis?
            [:span {:class (stl/css :hover-chevron)
                    :on-click (fn [event]
                                (toggle-axis-menu event id))}
             [:> icon* {:icon-id i/arrow-down :size "s"}]])]
         (when (and editable-axis? (= axis-menu id))
           (mf/portal
            (mf/html
             [:div {:class (stl/css :add-variable-popover)
                    :style #js {:left (str (:left @axis-menu-position*) "px")
                                :top (str (:top @axis-menu-position*) "px")}}
              [:> dropdown-menu* {:show true
                                  :id (str "token-axis-menu-" id)
                                  :class (stl/css :matrix-menu :axis-menu)
                                  :on-close #(on-axis-menu-change nil)}
               [:> dropdown-menu-item* {:class (stl/css :matrix-menu-item)
                                        :on-click #(on-rename % :axis axis)}
                (tr "labels.rename")]
               [:> dropdown-menu-item* {:class (stl/css :matrix-menu-item :danger-menu-item)
                                        :on-click #(confirm-delete-axis axis)}
                (tr "labels.delete")]]])
            popup-container))])
      (when can-edit
        [:> icon-button* {:icon i/add
                          :variant "ghost"
                          :aria-label (tr "workspace.tokens.matrix.add-axis")
                          :on-click open-add-axis}])]
     [:div {:class (stl/css :panel-actions)}
      (when (and can-edit (smallpen/enabled?))
        [:> icon-button* {:icon i/import-export
                          :variant "ghost"
                          :aria-label (tr "smallpen.tokens.import.title")
                          :data-testid "smallpen-import-tokens-button"
                          :on-click #(modal/show! :tokens/import {})}])
      (when (and can-edit (some (complement :root?) axes))
        [:> icon-button* {:icon i/settings
                          :variant "ghost"
                          :aria-label (tr "workspace.tokens.matrix.current-combination")
                          :on-click on-open-combination}])
      (when show-expand-action
        [:> icon-button* {:icon i/expand
                          :data-testid "smallpen-token-matrix-expand"
                          :aria-expanded expanded
                          :variant "ghost"
                          :aria-label (if expanded
                                        (tr "labels.collapse")
                                        (tr "workspace.sidebar.expand"))
                          :on-click on-toggle-expanded}])
      [:> icon-button* {:icon i/close
                        :variant "ghost"
                        :aria-label (tr "labels.close")
                        :on-click on-close}]]]))

(mf/defc variant-header*
  [{:keys [variants options compact active-axis variant-menu can-edit expanded
           on-variant-menu-change on-open-contracts on-rename]}]
  (let [editable-variant? (and can-edit (not (:root? active-axis)))
        add-variant
        (mf/use-fn
         (mf/deps active-axis options)
         (fn [event]
           (when-let [{:keys [write-set-id]} (first options)]
             (dom/stop-propagation event)
             (st/emit! (sptm/duplicate-token-matrix-variant
                        (:name active-axis)
                        write-set-id :inherit? true)))))

        confirm-delete-variant
        (mf/use-fn
         (fn [variant]
           (on-variant-menu-change nil)
           (st/emit!
            (modal/show {:type :confirm
                         :title (tr "workspace.tokens.matrix.delete-variant")
                         :message (tr "workspace.tokens.matrix.delete-variant-message" (:name variant))
                         :accept-label (tr "labels.delete")
                         :on-accept #(st/emit!
                                      (sptm/delete-token-matrix-variant
                                       (:name active-axis)
                                       (:set-id variant)))}))))]

    [:div {:class (stl/css-case :variant-header true
                                :variant-header-expanded expanded)
           :style (grid-style (count variants))}
     [:div {:class (stl/css :name-header)}
      [:span (tr "workspace.tokens.matrix.name")]
      [:button {:type "button"
                :class (stl/css :contract-button)
                :title (tr "workspace.tokens.matrix.global-contract")
                :on-click (when can-edit on-open-contracts)
                :disabled (not can-edit)}
       [:> icon* {:icon-id i/lock :size "s"}]]]
     (for [{:keys [id name active? base?] :as variant} variants
           :let [editable? (and editable-variant? (not base?))]]
       [:div {:key (str id)
              :class (stl/css-case :variant-heading true
                                   :variant-heading-active active?)
              :on-context-menu (when editable?
                                 (fn [event]
                                   (dom/prevent-default event)
                                   (on-variant-menu-change id)))}
        (when-not (or base? (:root? active-axis) compact)
          [:button {:type "button"
                    :class (stl/css-case :variant-active-button true
                                         :variant-active-button-selected active?)
                    :aria-label (tr "workspace.tokens.matrix.activate-variant" name)
                    :aria-pressed active?
                    :disabled (not editable?)
                    :on-click #(when editable?
                                 (st/emit!
                                  (sptm/activate-token-matrix-variant
                                   (:name active-axis)
                                   (:set-id variant))))}
           [:span]])
        (if compact
          [:select {:class (stl/css :current-option)
                    :aria-label (:name active-axis)
                    :disabled (not can-edit)
                    :value (str id)
                    :on-change (fn [event]
                                 (let [value (dom/get-target-val event)]
                                   (when-let [next-option (some #(when (= value (str (:id %))) %) options)]
                                     (st/emit! (sptm/activate-token-matrix-variant
                                                (:name active-axis) (:set-id next-option))))))}
           (for [option options]
             [:option {:key (str (:id option)) :value (str (:id option))} (:name option)])]
          [:span {:class (stl/css :variant-name)
                  :title (when base? (tr "smallpen.tokens.shared"))} name])
        (when editable?
          [:button {:type "button"
                    :class (stl/css :variant-menu-button)
                    :aria-label (tr "workspace.tokens.matrix.variant-menu" name)
                    :on-click (fn [event]
                                (dom/stop-propagation event)
                                (on-variant-menu-change (when-not (= variant-menu id) id)))}
           [:> icon* {:icon-id i/arrow-down :size "s"}]])
        (when editable?
          [:> dropdown-menu* {:show (= variant-menu id)
                              :id (str "token-variant-menu-" id)
                              :class (stl/css :matrix-menu :variant-menu)
                              :on-close #(on-variant-menu-change nil)}
           [:> dropdown-menu-item* {:class (stl/css :matrix-menu-item)
                                    :on-click #(on-rename % :variant variant)}
            (tr "labels.rename")]
           [:> dropdown-menu-item* {:class (stl/css :matrix-menu-item)
                                    :on-click #(st/emit! (sptm/duplicate-token-matrix-variant
                                                          (:name active-axis) (:set-id variant)))}
            (tr "smallpen.tokens.copy-option")]
           [:> dropdown-menu-item* {:class (stl/css :matrix-menu-item :danger-menu-item)
                                    :on-click #(confirm-delete-variant variant)}
            (tr "labels.delete")]])])
     (when editable-variant?
       [:> icon-button* {:icon i/add
                         :variant "ghost"
                         :aria-label (tr "workspace.tokens.matrix.add-variant")
                         :on-click add-variant}])]))

(mf/defc add-variable-menu*
  [{:keys [position types on-add on-close on-override]}]
  (let [popup-container (hooks/use-portal-container :popup)]
    (mf/portal
     (mf/html
      [:div {:class (stl/css :add-variable-popover)
             :style #js {:left (str (:left position) "px")
                         :bottom (str (:bottom position) "px")}}
       [:> dropdown-menu* {:show true
                           :id "token-matrix-add-variable"
                           :class (stl/css :matrix-menu :add-variable-menu)
                           :on-close on-close}
        (when on-override
          [:> dropdown-menu-item* {:class (stl/css :matrix-menu-item)
                                   :on-click on-override}
           (tr "smallpen.tokens.override-existing")])
        (for [type types]
          (let [{:keys [title]} (get dwta/token-properties type)]
            [:> dropdown-menu-item* {:key (name type)
                                     :class (stl/css :matrix-menu-item :type-menu-item)
                                     :on-click #(on-add % type)}
             [:> icon* {:icon-id (group/token-section-icon type) :size "s"}]
             [:span title]]))]])
     popup-container)))
