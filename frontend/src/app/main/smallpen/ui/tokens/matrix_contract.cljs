;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.matrix-contract
  (:require-macros [app.main.style :as stl])
  (:require
   [app.main.data.workspace.tokens.application :as dwta]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.workspace.tokens.management.group :as group]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(def ^:private default-contract
  {:mode :warn
   :prefix "--"
   :separator :hyphen
   :case :kebab})

(defn- contract-preview
  [{:keys [prefix separator]}]
  (str prefix
       (case separator
         :dot "color.accent.primary"
         :underscore "color_accent_primary"
         "color-accent-primary")))

(mf/defc contract-row*
  {::mf/private true}
  [{:keys [type title global? drafts on-change]}]
  (let [key (if global? [:global :global] [:type type])
        global-contract (merge default-contract (get drafts [:global :global]))
        draft (get drafts key)
        contract (if global?
                   global-contract
                   (merge global-contract (dissoc draft :mode)))
        mode (if global?
               (:mode contract)
               (or (:mode draft) :inherit))]
    [:tr {:class (when global? (stl/css :contract-global-row))}
     [:th {:scope "row"
           :class (stl/css :contract-type-cell)}
      [:span {:class (stl/css :contract-type)}
       [:> icon* {:icon-id (if global?
                             i/tokens
                             (group/token-section-icon type))
                  :size "s"}]
       [:span title]]]
     [:td
      [:select {:class (stl/css :contract-table-select)
                :value (name mode)
                :aria-label (str title " " (tr "workspace.tokens.matrix.contract-mode"))
                :on-change #(on-change key :mode (keyword (dom/get-target-val %)))}
       (when-not global?
         [:option {:value "inherit"}
          (tr "workspace.tokens.matrix.contract.inherit")])
       [:option {:value "open"} (tr "workspace.tokens.matrix.contract.open")]
       [:option {:value "warn"} (tr "workspace.tokens.matrix.contract.warn")]
       [:option {:value "enforce"} (tr "workspace.tokens.matrix.contract.enforce")]]]
     [:td
      [:input {:class (stl/css :contract-table-input)
               :value (:prefix contract)
               :aria-label (str title " " (tr "workspace.tokens.matrix.contract-prefix"))
               :on-change #(on-change key :prefix (dom/get-target-val %))}]]
     [:td
      [:select {:class (stl/css :contract-table-select)
                :value (name (:separator contract))
                :aria-label (str title " " (tr "workspace.tokens.matrix.contract-separator"))
                :on-change #(on-change key :separator (keyword (dom/get-target-val %)))}
       [:option {:value "hyphen"} (tr "workspace.tokens.matrix.separator.hyphen")]
       [:option {:value "dot"} (tr "workspace.tokens.matrix.separator.dot")]
       [:option {:value "underscore"} (tr "workspace.tokens.matrix.separator.underscore")]]]
     [:td
      [:code {:class (stl/css :contract-table-preview)}
       (contract-preview contract)]]]))

(mf/defc contract-drawer*
  [{:keys [show expanded types drafts on-change on-close]}]
  (when show
    [:aside {:class (stl/css-case :contract-drawer true
                                  :contract-drawer-expanded expanded)}
     [:div {:class (stl/css :drawer-header)}
      [:div
       [:div {:class (stl/css :drawer-eyebrow)}
        (tr "workspace.tokens.matrix.contract")]
       [:h2 {:class (stl/css :drawer-title)}
        (tr "workspace.tokens.matrix.contract.type-table")]]
      [:> icon-button* {:icon i/close
                        :variant "ghost"
                        :aria-label (tr "labels.close")
                        :on-click on-close}]]
     [:p {:class (stl/css :drawer-description)}
      (tr "workspace.tokens.matrix.contract-description")]

     [:div {:class (stl/css :contract-table-scroll)}
      [:table {:class (stl/css :contract-table)}
       [:thead
        [:tr
         [:th {:class (stl/css :contract-table-header-cell)}
          (tr "workspace.tokens.matrix.contract.type-column")]
         [:th {:class (stl/css :contract-table-header-cell)}
          (tr "workspace.tokens.matrix.contract-mode")]
         [:th {:class (stl/css :contract-table-header-cell)}
          (tr "workspace.tokens.matrix.contract-prefix")]
         [:th {:class (stl/css :contract-table-header-cell)}
          (tr "workspace.tokens.matrix.contract-separator")]
         [:th {:class (stl/css :contract-table-header-cell)}
          (tr "workspace.tokens.matrix.contract-preview")]]]
       [:tbody
        [:> contract-row* {:global? true
                           :title (tr "workspace.tokens.matrix.contract.global")
                           :drafts drafts
                           :on-change on-change}]
        (for [type types]
          [:> contract-row* {:key (name type)
                             :type type
                             :title (get-in dwta/token-properties [type :title])
                             :drafts drafts
                             :on-change on-change}])]]]

     [:div {:class (stl/css :draft-note)}
      [:> icon* {:icon-id i/info :size "s"}]
      [:span (tr "workspace.tokens.matrix.contract-draft-note")]]]))
