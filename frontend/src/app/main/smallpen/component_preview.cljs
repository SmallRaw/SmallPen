;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.component-preview
  (:require-macros [app.main.style :as stl])
  (:require
   [app.main.data.workspace :as dw]
   [app.main.smallpen :as smallpen]
   [app.main.store :as st]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [clojure.string :as str]
   [rumext.v2 :as mf]))

;; Match English and Chinese user-authored category prefixes (written as escapes
;; so static i18n checks distinguish package data matching from UI strings).
(defn- category
  [component]
  (let [prefix (some-> component :category (str/split #"/") first str/trim str/lower-case)]
    (case prefix
      ("basic" "base" "foundation" "primitive" "\u57fa\u7840" "\u57fa\u7840\u7ec4\u4ef6") :basic
      ("business" "\u4e1a\u52a1" "\u4e1a\u52a1\u7ec4\u4ef6") :business
      :other)))

(defn- variant-label
  [component variant]
  (let [values (keep (fn [{:keys [id labels]}]
                       (when-let [value (get (:selection variant) (keyword id))]
                         (get labels (keyword value) value)))
                     (:axes component))]
    (if (seq values) (str/join " · " values) (tr "smallpen.preview.default-variant"))))

(defn- item-key
  [item]
  (if (:path item)
    [:token (:targetPackageId item) (:id item)]
    [:component (:packageId item) (:id item)]))

(mf/defc choices*
  {::mf/private true}
  [{:keys [title options value on-change]}]
  (if (<= (count options) 4)
    [:div {:class (stl/css :choices)
           :role "group"
           :aria-label title}
     (for [[id name] options]
       [:button {:key id
                 :type "button"
                 :aria-pressed (= id value)
                 :on-click #(on-change id)}
        name])]
    [:select {:class (stl/css :select)
              :aria-label title
              :value value
              :on-change #(on-change (dom/get-target-val %))}
     (for [[id name] options]
       [:option {:key id :value id} name])]))

(mf/defc component-preview*
  [{:keys [file-id]}]
  (let [catalog*   (mf/use-state nil)
        selection* (mf/use-state nil)
        variant*   (mf/use-state nil)
        themes*    (mf/use-state {})
        search*    (mf/use-state "")
        preview*   (mf/use-state nil)
        error*     (mf/use-state nil)
        catalog    @catalog*
        themes     @themes*
        entries    (concat (:components catalog) (:tokens catalog))
        item       (or (some #(when (= @selection* (item-key %)) %) entries)
                       (first entries))
        component  (when-not (:path item) item)
        variants   (:variants component)
        variant    (or (some #(when (= @variant* (:id %)) %) variants)
                       (first variants))
        groups     [[(tr "smallpen.preview.group.base") (filter #(= :basic (category %)) (:components catalog))]
                    [(tr "smallpen.preview.group.business") (filter #(= :business (category %)) (:components catalog))]
                    [(tr "smallpen.preview.group.other") (filter #(= :other (category %)) (:components catalog))]
                    ["Token" (:tokens catalog)]]
        query      (str/lower-case (str/trim @search*))]

    (mf/with-effect [file-id themes]
      (let [controller (js/AbortController.)
            signal     (.-signal controller)]
        (reset! error* nil)
        (-> (smallpen/fetch-component-workbench file-id (vals themes) nil nil signal)
            (.then (fn [value]
                     (when-not (.-aborted signal)
                       (reset! catalog* value))))
            (.catch (fn [error]
                      (when-not (.-aborted signal)
                        (reset! error* (.-message error))))))
        #(.abort controller)))

    (mf/with-effect [file-id themes (:id component) (:packageId component) (:id variant)]
      (when component
        (let [controller (js/AbortController.)
              signal     (.-signal controller)]
          (reset! preview* nil)
          (-> (smallpen/fetch-component-workbench file-id (vals themes) component variant signal)
              (.then (fn [value]
                       (when-not (.-aborted signal)
                         (reset! preview* value))))
              (.catch (fn [error]
                        (when-not (.-aborted signal)
                          (reset! preview* {:error (.-message error)})))))
          #(.abort controller))))

    [:section {:class (stl/css :preview)
               :data-testid "smallpen-component-preview"}
     [:header {:class (stl/css :header)}
      [:h1 (tr "smallpen.preview.title")]
      [:div {:class (stl/css :themes)}
       (for [[group options] (group-by :group (:themes catalog))
             :let [active (:path (some #(when (:active %) %) options))
                   choices (mapv (juxt :path :name) options)]]
         [:div {:key group :class (stl/css :theme)}
          [:span group]
          [:> choices* {:title group
                        :options (cond-> choices
                                   (nil? active) (conj ["" (tr "smallpen.preview.project-default")]))
                        :value (or (get themes group) active "")
                        :on-change #(if (seq %)
                                      (swap! themes* assoc group %)
                                      (swap! themes* dissoc group))}]])
       (when (seq themes)
         [:button {:type "button" :class (stl/css :reset) :on-click #(reset! themes* {})}
          (tr "smallpen.preview.reset-themes")])]
      [:button {:type "button"
                :class (stl/css :close)
                :on-click #(st/emit! (dw/remove-layout-flag :smallpen-component-preview))}
       (tr "smallpen.preview.back-to-canvas")]]

     (when @error* [:p {:role "alert"} @error*])
     (when (and (nil? catalog) (nil? @error*))
       [:p {:role "status"} (tr "labels.loading")])
     (when catalog
       [:div {:class (stl/css :content)}
        [:aside {:class (stl/css :catalog)}
         [:div {:class (stl/css :search)}
          [:> icon* {:icon-id i/search :size "s" :aria-hidden true}]
          [:input {:type "search"
                   :aria-label (tr "smallpen.preview.search")
                   :placeholder (tr "smallpen.preview.search-placeholder")
                   :value @search*
                   :on-change #(reset! search* (dom/get-target-val %))}]]
         [:nav {:aria-label (tr "smallpen.preview.catalog-label")}
          (for [[title items] groups
                :let [matches (filter #(str/includes? (str/lower-case (or (:name %) (:path %))) query) items)]
                :when (seq matches)]
            [:section {:key title}
             [:h2 title]
             (for [entry matches
                   :let [key (item-key entry)]]
               [:button {:key (pr-str key)
                         :type "button"
                         :title (:packageName entry)
                         :aria-current (= key (item-key item))
                         :on-click #(do (reset! selection* key)
                                        (reset! variant* nil))}
                (or (:name entry) (:path entry))])])]]
        [:article {:class (stl/css :specimen)}
         (if (nil? item)
           [:p (tr "smallpen.preview.empty")]
           [:*
            [:header {:class (stl/css :specimen-heading)}
             [:div
              [:h2 (or (:name item) (:path item))]
              (when-let [description (:description item)] [:p description])]
             (when-let [detail (or (:category item) (:type item))]
               [:span detail])]
            [:div {:class (stl/css :stage)
                   :aria-live "polite"}
             (cond
               (nil? component)
               [:div
                (when (= "color" (:type item))
                  [:div {:class (stl/css :swatch)
                         :style #js {:backgroundColor (:value item)}}])
                [:pre (js/JSON.stringify (clj->js (:value item)) nil 2)]]

               (:error @preview*) [:p {:role "alert"} (:error @preview*)]

               (nil? @preview*) [:p (tr "labels.loading")]

               :else
               [:img {:src (str "data:image/png;base64," (:base64 @preview*))
                      :alt (:name item)
                      :style #js {:width (str (:width @preview*) "px")}
                      :width (:width @preview*)
                      :height (:height @preview*)}])]
            (when component
              [:footer {:class (stl/css :variants)}
               (when (seq variants)
                 [:div {:class (stl/css :variant-control)}
                  [:span (tr "smallpen.preview.variant")]
                  [:> choices* {:title (tr "smallpen.preview.variant-label")
                                :options (mapv (fn [candidate]
                                                 [(:id candidate) (variant-label component candidate)])
                                               variants)
                                :value (:id variant)
                                :on-change #(reset! variant* %)}]])
               (when-some [width (:componentWidth @preview*)]
                 [:span {:class (stl/css :dimensions)}
                  (str (js/Math.round width) " × " (js/Math.round (:componentHeight @preview*)))])])])]])]))
