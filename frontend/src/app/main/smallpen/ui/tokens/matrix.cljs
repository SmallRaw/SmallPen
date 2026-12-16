;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.matrix
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.geom.point :as gpt]
   [app.common.types.tokens-lib :as ctob]
   [app.main.data.common :as dcm]
   [app.main.data.modal :as modal]
   [app.main.data.workspace.tokens.application :as dwta]
   [app.main.data.workspace.tokens.library-edit :as dwtl]
   [app.main.refs :as refs]
   [app.main.smallpen.token-matrix :as sptm]
   [app.main.smallpen.ui.tokens.combination-dialog :refer [combination-dialog*]]
   [app.main.smallpen.ui.tokens.matrix-cell :as matrix-cell :refer [token-value-cell*]]
   [app.main.smallpen.ui.tokens.matrix-contract :refer [contract-drawer*]]
   [app.main.smallpen.ui.tokens.matrix-data :as matrix-data]
   [app.main.smallpen.ui.tokens.matrix-header :as matrix-header
    :refer [add-variable-menu* axis-bar* variant-header*]]
   [app.main.smallpen.ui.tokens.matrix-popover :refer [popover-viewport-gap]]
   [app.main.smallpen.ui.tokens.matrix-rename :as matrix-rename :refer [rename-popover*]]
   [app.main.store :as st]
   [app.main.ui.context :as ctx]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.hooks :as hooks]
   [app.main.ui.workspace.tokens.management :as management]
   [app.main.ui.workspace.tokens.management.context-menu :refer [token-context-menu]]
   [app.main.ui.workspace.tokens.management.group :as group]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(mf/defc pencil-icon*
  {::mf/private true}
  []
  [:svg {:view-box "0 0 16 16"
         :width 16
         :height 16
         :fill "none"
         :aria-hidden true}
   [:path {:d "M10.75 2.25a1.77 1.77 0 0 1 2.5 2.5L5.2 12.8l-3.05.7.7-3.05 7.9-8.2Z"
           :stroke "currentColor"
           :stroke-width 1.25
           :stroke-linecap "round"
           :stroke-linejoin "round"}]
   [:path {:d "m9.5 3.5 3 3"
           :stroke "currentColor"
           :stroke-width 1.25}]])

(mf/defc token-matrix*
  [{:keys [tokens-lib initial-expanded show-expand-action on-close]
    :or {initial-expanded false
         show-expand-action true}}]
  (let [user-can-edit? (mf/use-ctx ctx/can-edit?)
        read-only? (mf/use-ctx ctx/workspace-read-only?)
        can-edit? (and user-can-edit? (not read-only?))
        selected-token-set-id (mf/deref refs/selected-token-set-id)
        themes (mf/with-memo [tokens-lib]
                 (matrix-data/project-axes tokens-lib))
        axes   (mf/with-memo [tokens-lib themes]
                 (into themes (matrix-data/root-axes tokens-lib)))

        active-axis-id* (mf/use-state #(some-> axes first :id))
        active-axis-id (deref active-axis-id*)
        active-axis (or (some #(when (= (:id %) active-axis-id) %) axes)
                        (first axes))
        variants (:variants active-axis)
        rows (mf/with-memo [tokens-lib active-axis]
               (if active-axis
                 (matrix-data/project-rows tokens-lib active-axis)
                 []))
        tokens-by-variant
        (mf/with-memo [tokens-lib active-axis]
          (into {}
                (map (fn [variant]
                       [(:id variant)
                        (matrix-data/variant-resolution-tokens
                         tokens-lib
                         active-axis
                         variant)]))
                variants))
        resolved-tokens-by-variant
        (matrix-cell/use-resolved-variant-tokens tokens-by-variant)

        expanded* (mf/use-state initial-expanded)
        expanded? (deref expanded*)
        panel-ref (mf/use-ref nil)
        axis-menu* (mf/use-state nil)
        variant-menu* (mf/use-state nil)
        add-menu* (mf/use-state nil)
        combination-open* (mf/use-state false)
        contract-open* (mf/use-state false)
        contract-drafts* (mf/use-state {})
        context-row* (mf/use-state nil)
        previous-can-edit-ref (mf/use-ref can-edit?)
        popup-container       (hooks/use-portal-container :popup)
        addable-token-types   (first (management/get-sorted-token-groups {}))

        select-axis      (mf/use-fn #(reset! active-axis-id* %))
        set-axis-menu    (mf/use-fn #(reset! axis-menu* %))
        set-variant-menu (mf/use-fn #(reset! variant-menu* %))
        toggle-expanded  (mf/use-fn #(swap! expanded* not))
        open-combination (mf/use-fn #(reset! combination-open* true))
        close-add-menu   (mf/use-fn #(reset! add-menu* nil))

        close-header-menus
        (mf/use-fn
         (fn []
           (reset! axis-menu* nil)
           (reset! variant-menu* nil)))

        {:keys [rename-target* rename-value* rename-description* rename-error*
                open-rename close-rename save-rename]}
        (matrix-rename/use-rename tokens-lib axes active-axis close-header-menus select-axis)

        {:keys [inline-edit* on-start-edit on-change-value on-save-value
                on-save-choice on-open-color on-cancel]}
        (matrix-cell/use-inline-edit tokens-lib active-axis can-edit? panel-ref)

        close-panel
        (mf/use-fn
         (mf/deps expanded? on-close)
         (fn []
           (cond
             on-close
             (on-close)

             expanded?
             (reset! expanded* false)

             :else
             (st/emit! (dcm/go-to-workspace :layout :layers)))))

        change-combination
        (mf/use-fn
         (fn [value axis]
           (when-let [variant (some #(when (= (str (:id %)) value) %)
                                    (:variants axis))]
             (st/emit! (sptm/activate-token-matrix-variant
                        (:name axis)
                        (:set-id variant))))))

        open-contracts
        (mf/use-fn
         (fn [event]
           (dom/stop-propagation event)
           (reset! contract-open* true)))

        change-contract
        (mf/use-fn
         (fn [key field value]
           (swap! contract-drafts* assoc-in [key field] value)))

        open-token-rename
        (mf/use-fn
         (mf/deps active-axis open-rename)
         (fn [event {:keys [name type definitions]}]
           (reset! add-menu* nil)
           (st/emit! (dwtl/assign-token-context-menu nil))
           (let [description (or (some-> definitions first :token :description) "")]
             (open-rename event
                          :token
                          {:name name
                           :description description
                           :type type
                           :type-title (get-in dwta/token-properties [type :title])
                           :axis-name (:name active-axis)
                           :definitions definitions}))))

        open-token-menu
        (mf/use-fn
         (fn [event row]
           (dom/prevent-default event)
           (dom/stop-propagation event)
           (when-let [{:keys [token set-id]} (some #(when (:token %) %) (:cells row))]
             (reset! add-menu* nil)
             (let [target (dom/get-current-target event)
                   rect (.getBoundingClientRect target)
                   x (max 8 (- (.-left rect) 244))
                   y (min (.-top rect) (- (.-innerHeight js/window) 180))]
               (reset! context-row* row)
               (st/emit!
                (when (not= selected-token-set-id set-id)
                  (dwtl/set-selected-token-set-id set-id))
                (dwtl/assign-token-context-menu
                 {:type :token
                  :position (gpt/point x y)
                  :token-id (:id token)}))))))

        toggle-add-menu
        (mf/use-fn
         (fn [event]
           (dom/stop-propagation event)
           (if @add-menu*
             (reset! add-menu* nil)
             (let [_ (st/emit! (dwtl/assign-token-context-menu nil))
                   rect (.getBoundingClientRect (dom/get-current-target event))
                   left (-> (.-left rect)
                            (max 8)
                            (min (- (.-innerWidth js/window) 232)))
                   bottom (+ (- (.-innerHeight js/window) (.-top rect)) popover-viewport-gap)]
               (reset! add-menu* {:left left :bottom bottom})))))

        delete-context-token
        (mf/use-fn
         (fn [_token]
           (st/emit! (sptm/delete-token-matrix-row
                      (:definitions @context-row*)))))

        add-token
        (mf/use-fn
         (mf/deps selected-token-set-id tokens-lib variants)
         (fn [_event type]
           (let [variant-set-ids (->> variants
                                      (keep :write-set-id)
                                      distinct
                                      vec)
                 set-id (or (first variant-set-ids)
                            selected-token-set-id
                            (some-> tokens-lib ctob/get-sets first ctob/get-id))
                 {:keys [title modal]} (get dwta/token-properties type)
                 {:keys [key fields]} modal]
             (reset! add-menu* nil)
             (st/emit!
              (modal/show key {:position :center
                               :owner-bounds (let [rect (.getBoundingClientRect (mf/ref-val panel-ref))]
                                               {:top (.-top rect) :left (.-left rect)
                                                :right (- js/window.innerWidth (.-right rect))
                                                :bottom (- js/window.innerHeight (.-bottom rect))})
                               :selected-token-set-id set-id
                               :fields fields
                               :title title
                               :action "create"
                               :token-type type
                               :on-create-token
                               (when (seq variant-set-ids)
                                 (fn [token undo-group]
                                   (sptm/create-token-in-sets
                                    variant-set-ids
                                    token
                                    :undo-group undo-group)))})))))]

    ;; A domain without an active variant stays inactive: opening the panel
    ;; never writes; only the variant buttons activate one.
    (mf/with-effect [can-edit?]
      (let [previous-can-edit? (mf/ref-val previous-can-edit-ref)]
        (mf/set-ref-val! previous-can-edit-ref can-edit?)
        (when (and previous-can-edit? (not can-edit?))
          (reset! axis-menu* nil)
          (reset! variant-menu* nil)
          (reset! add-menu* nil)
          (reset! combination-open* false)
          (reset! contract-open* false)
          (reset! context-row* nil)
          (reset! rename-target* nil)
          (reset! inline-edit* nil)
          (st/emit! (dwtl/assign-token-context-menu nil)
                    (modal/hide)))))

    [:section {:ref panel-ref
               :class (stl/css-case :matrix-panel true
                                    :matrix-panel-expanded expanded?)
               :data-testid "smallpen-token-matrix"
               :data-expanded (str expanded?)
               :on-context-menu dom/prevent-default-context-menu}
     [:> axis-bar* {:axes axes
                    :active-axis active-axis
                    :axis-menu @axis-menu*
                    :can-edit can-edit?
                    :expanded expanded?
                    :show-expand-action show-expand-action
                    :on-select-axis select-axis
                    :on-axis-menu-change set-axis-menu
                    :on-rename open-rename
                    :on-open-combination open-combination
                    :on-toggle-expanded toggle-expanded
                    :on-close close-panel}]

     [:div {:class (stl/css :matrix-scroll)}
      [:div {:class (stl/css :matrix-content)}
       [:> variant-header* {:variants variants
                            :active-axis active-axis
                            :variant-menu @variant-menu*
                            :can-edit can-edit?
                            :expanded expanded?
                            :on-variant-menu-change set-variant-menu
                            :on-open-contracts open-contracts
                            :on-rename open-rename}]

       (if (seq rows)
         [:div {:class (stl/css :token-rows)}
          (for [{:keys [name type cells] :as row} rows]
            [:div {:key name
                   :class (stl/css :token-row)
                   :style (matrix-header/grid-style (count variants))
                   :on-context-menu (when can-edit?
                                      #(open-token-menu % row))}
             [:div {:class (stl/css :token-name-cell)}
              [:span {:class (stl/css :type-icon)
                      :title (get-in dwta/token-properties [type :title])}
               [:> icon* {:icon-id (group/token-section-icon type) :size "s"}]]
              [:span {:class (stl/css :token-name)} name]
              (when can-edit?
                [:button {:type "button"
                          :class (stl/css :token-rename-button)
                          :aria-label (tr "workspace.tokens.matrix.rename-token-menu" name)
                          :title (tr "workspace.tokens.matrix.rename-token-menu" name)
                          :on-click #(open-token-rename % row)}
                 [:> pencil-icon*]])]
             (for [[index cell] (map-indexed vector cells)]
               [:div {:key (str name "-" index)
                      :class (stl/css-case :token-value-wrapper true
                                           :token-value-wrapper-active
                                           (:active? (nth variants index)))}
                [:> token-value-cell* {:cell (assoc cell
                                                    :matrix-cell-id
                                                    [(:id active-axis) index name])
                                       :can-edit? can-edit?
                                       :edit @inline-edit*
                                       :expanded expanded?
                                       :reference-options
                                       (matrix-data/reference-options tokens-lib
                                                                      (matrix-cell/cell-token cell)
                                                                      (:variant cell))
                                       :resolved-tokens
                                       (get resolved-tokens-by-variant
                                            (-> cell :variant :id))
                                       :on-start-edit on-start-edit
                                       :on-change-value on-change-value
                                       :on-save-value on-save-value
                                       :on-save-choice on-save-choice
                                       :on-open-color on-open-color
                                       :on-cancel on-cancel}]])
             [:div {:class (stl/css :row-actions)}
              (when (and can-edit? (some :token cells))
                [:> icon-button* {:icon i/menu
                                  :variant "ghost"
                                  :aria-label (tr "workspace.tokens.matrix.token-menu" name)
                                  :on-click #(open-token-menu % row)}])]])]
         [:div {:class (stl/css :empty-matrix)}
          [:span (tr "workspace.tokens.matrix.empty")]])]]

     (when (and can-edit? active-axis)
       [:div {:class (stl/css :add-variable-wrapper)}
        [:> button* {:variant "secondary"
                     :icon i/add
                     :aria-expanded (some? @add-menu*)
                     :aria-haspopup "menu"
                     :on-click toggle-add-menu}
         (tr "workspace.tokens.matrix.add-variable")]])

     (when (and can-edit? @add-menu*)
       [:> add-variable-menu* {:position @add-menu*
                               :types addable-token-types
                               :on-add add-token
                               :on-close close-add-menu}])

     (when can-edit?
       [:& token-context-menu {:on-delete-token delete-context-token}])
     [:> combination-dialog* {:axes themes
                              :show (and can-edit? @combination-open*)
                              :on-change (when can-edit? change-combination)
                              :on-close #(reset! combination-open* false)}]
     (when (and can-edit? @rename-target*)
       (mf/portal
        (mf/html
         [:> rename-popover* {:target @rename-target*
                              :position (:position @rename-target*)
                              :value @rename-value*
                              :description @rename-description*
                              :error @rename-error*
                              :on-change #(reset! rename-value* (dom/get-target-val %))
                              :on-description-change #(reset! rename-description*
                                                              (dom/get-target-val %))
                              :on-close close-rename
                              :on-save save-rename}])
        popup-container))
     [:> contract-drawer* {:show (and can-edit? @contract-open*)
                           :expanded expanded?
                           :types addable-token-types
                           :drafts @contract-drafts*
                           :on-change (when can-edit? change-contract)
                           :on-close #(reset! contract-open* false)}]]))
