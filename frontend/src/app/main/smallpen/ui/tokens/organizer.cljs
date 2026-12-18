;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.organizer
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.types.tokens-lib :as ctob]
   [app.main.smallpen.token-matrix :as matrix]
   [app.main.store :as st]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [clojure.string :as str]
   [rumext.v2 :as mf]))

(defn- destinations [axes]
  (into [{:id "keep" :keep? true :label (tr "smallpen.organize.keep")}
         {:id "new" :new? true :label (tr "smallpen.organize.new")}]
        (mapcat (fn [{:keys [id name variants]}]
                  (cons {:id (str "group:" id) :group id :label (tr "smallpen.organize.fill" name)}
                        (map (fn [{:keys [set-id set-name]}]
                               {:id (str set-id) :group id :option set-id
                                :label (tr "smallpen.organize.only" set-name)}) variants))))
        axes))

(defn- remembered [key]
  (try
    (set (js->clj (js/JSON.parse (.getItem js/localStorage key))))
    (catch :default _ #{})))

(mf/defc shared-tools*
  [{:keys [lib base-id axes index can-edit shared toggle]}]
  (let [tokens (ctob/get-tokens lib base-id)
        names (sort (keys tokens))
        storage (str "smallpen.shared." (:current-file-id @st/state) "." base-id)
        identifier #(str (:id (get tokens %)))
        kept* (mf/use-state #(remembered storage))
        pending? (some #(not (contains? @kept* (identifier %))) names)
        open* (mf/use-state false)
        dialog (mf/use-ref nil)
        selected* (mf/use-state #{})
        choices* (mf/use-state {})
        group* (mf/use-state "")
        group (str/trim @group*)
        items (destinations axes)
        lookup (into {} (map (juxt :id identity)) items)
        plans (into {} (for [key @selected*
                             :let [choice (lookup (get @choices* key))]
                             :when (and choice (get tokens key))]
                         [key (matrix/shared-plan axes (index key) choice)]))
        create? (some :new? (vals plans))
        invalid? (and create? (or (not (re-matches #"[a-z][a-z0-9-]*" group))
                                  (some #(= group (str/lower-case (:name %))) axes)))
        ready? (and (seq plans) (= (count plans) (count @selected*))
                    (not invalid?) (not-any? #(or (:occupied? %) (:blocked %)) (vals plans)))
        close #(.close (mf/ref-val dialog))
        save (fn []
               (let [moves (into {} (remove (comp :keep? val)) plans)
                     kept (into @kept* (map identifier) (remove (set (keys moves)) (keys plans)))]
                 (reset! kept* kept)
                 (try (.setItem js/localStorage storage (js/JSON.stringify (clj->js kept)))
                      (catch :default _ nil))
                 (close)
                 (when (seq moves)
                   (st/emit! (matrix/organize-shared lib base-id moves group)))))
        picker (fn [key]
                 (let [placeholder (if key (tr "smallpen.organize.where") (tr "smallpen.organize.bulk"))]
                   (mf/html [:select {:aria-label (or key placeholder)
                                      :disabled (and (nil? key) (empty? @selected*))
                                      :value (get @choices* key "")
                                      :on-change (fn [event]
                                                   (let [choice (dom/get-target-val event)]
                                                     (when key (swap! selected* conj key))
                                                     (swap! choices* merge (zipmap (if key [key] @selected*) (repeat choice)))))}
                             [:option {:value "" :disabled true} placeholder]
                             (for [{:keys [id label]} items]
                               [:option {:key id :value id} label])])))]
    [:div {:class (stl/css :bar)}
     [:button {:type "button" :disabled (nil? toggle) :on-click toggle
               :data-testid "shared-view" :aria-pressed (boolean shared)}
      (if shared (tr "smallpen.organize.back") (tr "smallpen.organize.count" (count names)))]
     (when can-edit
       [:button {:type "button" :data-pending (str (boolean pending?))
                 :data-testid "shared-organize"
                 :on-click (fn []
                             (reset! selected* #{})
                             (reset! choices* {})
                             (reset! group* "")
                             (reset! open* true)
                             (.showModal (mf/ref-val dialog)))}
        (tr "smallpen.organize.action")])
     (when can-edit
       [:dialog {:ref dialog :class (stl/css :organizer)
                 :aria-label (tr "smallpen.organize.title")
                 :on-close #(reset! open* false)
                 :on-key-down dom/stop-propagation}
        [:strong (tr "smallpen.organize.title")]
        [:p (tr "smallpen.organize.help")]
        [:div {:class (stl/css :row)}
         [:input {:type "checkbox" :aria-label (tr "smallpen.organize.all")
                  :checked (= (count names) (count @selected*))
                  :on-change #(reset! selected* (if (.. % -target -checked) (set names) #{}))}]
         [:span (tr "smallpen.organize.selected" (count @selected*))]
         (picker nil)]
        (when create?
          [:div
           [:input {:value @group* :placeholder (tr "smallpen.organize.group")
                    :aria-label (tr "smallpen.organize.group")
                    :on-change #(reset! group* (dom/get-target-val %))}]
           (when invalid? [:small (tr "smallpen.organize.invalid")])])
        [:div {:class (stl/css :list)}
         (for [key (when @open* names)
               :let [{:keys [blocked occupied? loses priority]} (plans key)]]
           [:div {:key key :class (stl/css :row)}
            [:input {:type "checkbox" :aria-label key :checked (contains? @selected* key)
                     :on-change #(swap! selected* (if (.. % -target -checked) conj disj) key)}]
            [:span key [:br] [:code (str (:value (get tokens key)))]]
            (picker key)
            (when blocked [:small (tr "smallpen.organize.blocked" blocked)])
            (when occupied? [:small (tr "smallpen.organize.occupied")])
            (when (seq loses) [:small (tr "smallpen.organize.loses" (str/join ", " loses))])
            (when priority [:small (tr "smallpen.organize.priority" priority)])])]
        [:footer
         [:button {:type "button" :on-click close} (tr "labels.cancel")]
         [:button {:type "button" :disabled (not ready?) :on-click save}
          (tr "smallpen.organize.apply")]]])]))
