;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.matrix-cell
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.math :as mth]
   [app.common.types.token :as cto]
   [app.common.uuid :as uuid]
   [app.config :as cf]
   [app.main.data.modal :as modal]
   [app.main.data.style-dictionary :as sd]
   [app.main.data.tinycolor :as tinycolor]
   [app.main.data.tokenscript :as ts]
   [app.main.data.workspace.tokens.application :as dwta]
   [app.main.data.workspace.tokens.errors :as wte]
   [app.main.data.workspace.tokens.format :as dwtf]
   [app.main.smallpen.token-matrix :as sptm]
   [app.main.smallpen.ui.tokens.matrix-data :as matrix-data]
   [app.main.smallpen.ui.tokens.matrix-popover :refer [popup-position]]
   [app.main.store :as st]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.ds.utilities.swatch :refer [swatch*]]
   [app.main.ui.hooks :as hooks]
   [app.main.ui.workspace.tokens.management.forms.controls.token-parsing :as token-parsing]
   [app.main.ui.workspace.tokens.management.forms.validators :as validators]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [clojure.string :as str]
   [rumext.v2 :as mf]))

(def ^:private modal-editor-token-types
  #{:font-family :shadow :typography})

(def ^:private token-choice-values
  {:font-weight ["100" "200" "300" "400" "500" "600" "700" "800" "900" "950"]
   :text-case ["none" "uppercase" "lowercase" "capitalize"]
   :text-decoration ["none" "underline" "strike-through"]})

(defn- valid-color?
  [value]
  (and (string? value)
       (not (str/starts-with? value "{"))
       (js/CSS.supports "color" value)))

(defn- color-picker-data
  [value]
  (when-let [color (tinycolor/valid-color value)]
    {:color (tinycolor/->hex-string color)
     :opacity (tinycolor/alpha color)}))

(defn- color-opacity-label
  [opacity expanded]
  (str (if expanded
         (mth/precision (* opacity 100) 2)
         (mth/floor (* opacity 100)))
       "%"))

(defn- color-picker-value
  [original-value {:keys [color opacity]}]
  (when-let [color (tinycolor/valid-color color)]
    (let [original-color (tinycolor/valid-color original-value)
          original-format (some-> original-color tinycolor/color-format)
          opacity (or opacity 1)
          format (cond
                   (and (< opacity 1)
                        (or (nil? original-format)
                            (str/starts-with? original-format "hex")))
                   "rgba"

                   original-format
                   original-format

                   :else
                   "hex")]
      (-> color
          (tinycolor/set-alpha opacity)
          (tinycolor/->string format)))))

(defn- override-title
  [cell]
  (tr "workspace.tokens.matrix.override-warning"
      (str/join ", " (map :set-name (:matches cell)))
      (:set-name cell)))

(defn- coerce-inline-value
  [original-value value]
  (cond
    (number? value)
    value

    (and (number? original-value)
         (string? value)
         (re-matches #"^-?\d+(\.\d+)?$" value))
    (js/Number value)

    (and (boolean? original-value) (string? value))
    (case (str/lower-case value)
      "true" true
      "false" false
      value)

    :else
    value))

(defn- cell-edit-id
  [{:keys [matrix-cell-id set-id token]}]
  (or matrix-cell-id [set-id (:id token)]))

(defn cell-token
  [cell]
  (or (:token cell) (:template-token cell)))

(defn- token-reference?
  [value]
  (seq (cto/find-token-value-references value)))

(defn- resolved-value-label
  [token resolved-tokens]
  (let [resolved-token (get resolved-tokens (:name token))]
    (when (contains? resolved-token :resolved-value)
      (dwtf/format-token-value (:resolved-value resolved-token)))))

(defn use-resolved-variant-tokens
  [tokens-by-variant]
  (let [resolved* (mf/use-state tokens-by-variant)]
    (mf/with-effect [tokens-by-variant]
      (reset! resolved* tokens-by-variant)
      (if (contains? cf/flags :tokenscript)
        (do
          (reset! resolved*
                  (reduce-kv (fn [resolved variant-id tokens]
                               (assoc resolved variant-id (ts/resolve-tokens tokens)))
                             {}
                             tokens-by-variant))
          nil)
        (let [subscriptions
              (reduce-kv
               (fn [subscriptions variant-id tokens]
                 (if (seq tokens)
                   (conj subscriptions
                         (rx/sub! (sd/resolve-tokens tokens)
                                  #(swap! resolved* assoc variant-id %)))
                   subscriptions))
               []
               tokens-by-variant)]
          #(run! rx/dispose! subscriptions))))
    @resolved*))

(mf/defc inline-reference-editor*
  {::mf/private true}
  [{:keys [cell edit reference-options on-change-value on-save-value on-cancel]}]
  (let [input-ref (mf/use-ref nil)
        active-reference* (mf/use-state nil)
        active-index* (mf/use-state 0)
        position* (mf/use-state nil)
        popup-container (hooks/use-portal-container :popup)
        display-value (:value edit)
        options (->> (matrix-data/filter-reference-options
                      reference-options
                      (:partial @active-reference*))
                     (take 8)
                     vec)

        close-options
        (mf/use-fn
         (fn []
           (reset! active-reference* nil)
           (reset! active-index* 0)
           (reset! position* nil)))

        update-options
        (mf/use-fn
         (fn [value cursor]
           (if-let [active-reference
                    (token-parsing/extract-partial-token value cursor)]
             (do
               (reset! active-reference* active-reference)
               (reset! active-index* 0)
               (when-let [node (mf/ref-val input-ref)]
                 (reset! position* (popup-position node))))
             (close-options))))

        restore-cursor
        (mf/use-fn
         (fn [cursor]
           (js/requestAnimationFrame
            (fn []
              (when-let [node (mf/ref-val input-ref)]
                (dom/focus! node)
                (dom/set-selection-range! node cursor cursor))))))

        select-reference
        (mf/use-fn
         (mf/deps display-value on-change-value restore-cursor)
         (fn [option]
           (when-let [node (mf/ref-val input-ref)]
             (let [cursor (dom/selection-start node)
                   {:keys [value cursor]} (cto/insert-ref display-value cursor (:name option))]
               (on-change-value value)
               (close-options)
               (restore-cursor cursor)))))

        on-change
        (mf/use-fn
         (mf/deps on-change-value update-options)
         (fn [event]
           (let [node (dom/get-current-target event)
                 value (dom/get-target-val event)
                 cursor (dom/selection-start node)]
             (on-change-value value)
             (update-options value cursor))))

        on-key-down
        (mf/use-fn
         (mf/deps cell display-value options on-change-value on-save-value on-cancel
                  restore-cursor select-reference)
         (fn [event]
           (let [key (.-key event)
                 options-open? (some? @active-reference*)
                 option-count (count options)]
             (cond
               (and (= key "{")
                    (not (.-metaKey event))
                    (not (.-ctrlKey event))
                    (not (.-altKey event)))
               (let [node (dom/get-current-target event)
                     start (dom/selection-start node)
                     end (dom/selection-end node)
                     {:keys [value cursor]}
                     (matrix-data/complete-reference-opening display-value start end)]
                 (dom/prevent-default event)
                 (on-change-value value)
                 (reset! active-reference* {:start start :end (inc start) :partial ""})
                 (reset! active-index* 0)
                 (reset! position* (popup-position node))
                 (restore-cursor cursor))

               (and options-open? (= key "ArrowDown") (pos? option-count))
               (do
                 (dom/prevent-default event)
                 (swap! active-index* #(mod (inc %) option-count)))

               (and options-open? (= key "ArrowUp") (pos? option-count))
               (do
                 (dom/prevent-default event)
                 (swap! active-index* #(mod (dec %) option-count)))

               (and options-open?
                    (or (= key "Enter") (= key "Tab"))
                    (pos? option-count))
               (do
                 (dom/prevent-default event)
                 (dom/stop-propagation event)
                 (select-reference (nth options @active-index*)))

               (= key "Enter")
               (do
                 (dom/prevent-default event)
                 (dom/stop-propagation event)
                 (on-save-value event cell (dom/get-target-val event)))

               (= key "Escape")
               (do
                 (dom/prevent-default event)
                 (dom/stop-propagation event)
                 (if options-open?
                   (close-options)
                   (on-cancel)))

               :else nil))))]
    (mf/with-effect []
      (let [timeout-id
            (js/setTimeout
             (fn []
               (when-let [node (mf/ref-val input-ref)]
                 (dom/focus! node)
                 (let [cursor (count (dom/get-value node))]
                   (dom/set-selection-range! node cursor cursor))))
             50)]
        #(js/clearTimeout timeout-id)))
    [:*
     [:form {:class (stl/css-case :inline-value-form true
                                  :inline-value-error (some? (:error edit)))
             :title (or (:error edit) display-value)
             :on-submit (fn [event]
                          (on-save-value event cell
                                         (some-> (mf/ref-val input-ref) dom/get-value)))}
      (when (and (= :color (-> cell cell-token :type))
                 (valid-color? display-value))
        [:span {:class (stl/css :color-swatch)
                :style #js {:backgroundColor display-value}}])
      [:input {:ref input-ref
               :class (stl/css :inline-value-input)
               :value display-value
               :role "combobox"
               :aria-autocomplete "list"
               :aria-expanded (boolean @active-reference*)
               :aria-controls "token-matrix-reference-options"
               :aria-label (tr "workspace.tokens.token-value")
               :on-change on-change
               :on-blur (fn [event]
                          (close-options)
                          (on-save-value event cell (dom/get-target-val event)))
               :on-key-down on-key-down}]
      (when-let [error (:error edit)]
        [:span {:class (stl/css :inline-value-warning)
                :title error}
         [:> icon* {:icon-id i/msg-warning :size "s"}]])]
     (when (and @position* @active-reference*)
       (mf/portal
        (mf/html
         [:div {:id "token-matrix-reference-options"
                :class (stl/css :reference-options)
                :style #js {:left (str (:left @position*) "px")
                            :top (str (:top @position*) "px")
                            :width (str (:width @position*) "px")}
                :role "listbox"}
          (if (seq options)
            (for [[index option] (map-indexed vector options)]
              (let [resolved-value (:resolved-value option)
                    resolved-label (when (some? resolved-value)
                                     (dwtf/format-token-value resolved-value))
                    color-data (when (= :color (:type option))
                                 (color-picker-data resolved-value))]
                [:button {:key (str (:id option))
                          :type "button"
                          :role "option"
                          :aria-selected (= index @active-index*)
                          :class (stl/css-case :reference-option true
                                               :reference-option-active
                                               (= index @active-index*))
                          :on-pointer-enter #(reset! active-index* index)
                          :on-pointer-down (fn [event]
                                             (dom/prevent-default event)
                                             (dom/stop-propagation event)
                                             (select-reference option))}
                 [:span {:class (stl/css :reference-option-name)} (:name option)]
                 [:span {:class (stl/css :reference-option-meta)}
                  (if resolved-label
                    [:span {:class (stl/css :reference-option-preview)}
                     (when color-data
                       [:> swatch* {:background color-data
                                    :size "small"
                                    :show-tooltip false}])
                     [:span {:class (stl/css :reference-option-value)}
                      resolved-label]]
                    [:span {:class (stl/css :reference-option-type)}
                     (get-in dwta/token-properties [(:type option) :title])])
                  (when (false? (:available-in-variant? option))
                    [:span {:class (stl/css :reference-option-unset)}
                     (tr "workspace.tokens.matrix.reference-unset"
                         (:context-variant-name option))])]]))
            [:div {:class (stl/css :reference-options-empty)}
             (tr "workspace.tokens.matrix.no-reference-results")])])
        popup-container))]))

(mf/defc choice-value-cell*
  {::mf/private true}
  [{:keys [cell can-edit? choices reference-options on-save]}]
  (let [token (cell-token cell)
        value (if (or (:token cell) (:inherited cell))
                (dwtf/format-token-value (:value token))
                "")
        option-values (set choices)
        known-reference-values (into #{} (map #(str "{" (:name %) "}")) reference-options)
        unknown-value? (and (not (contains? option-values value))
                            (not (contains? known-reference-values value)))]
    [:div {:class (stl/css :choice-value-cell)}
     [:select {:class (stl/css :choice-value-select)
               :value value
               :disabled (not can-edit?)
               :aria-label (str (:name token) " " (tr "workspace.tokens.token-value"))
               :on-change #(on-save % cell (dom/get-target-val %))}
      (when (str/blank? value)
        [:option {:value "" :disabled true}
         (tr "workspace.tokens.matrix.unset")])
      (when unknown-value?
        [:option {:value value} value])
      (for [choice choices]
        [:option {:key choice :value choice} choice])
      (when (seq reference-options)
        [:optgroup {:label (tr "workspace.tokens.matrix.reference-options")}
         (for [option reference-options]
           (let [reference (str "{" (:name option) "}")
                 resolved-value (some-> (:resolved-value option)
                                        dwtf/format-token-value)]
             [:option {:key (str (:id option)) :value reference}
              (str reference
                   (when resolved-value
                     (str " · " resolved-value)))]))])]]))

(mf/defc token-value-cell*
  [{:keys [cell can-edit? edit expanded reference-options options-fn resolved-tokens on-start-edit
           on-change-value on-save-value on-save-choice on-open-color on-cancel]}]
  (if-let [token (cell-token cell)]
    (let [cell-id (cell-edit-id cell)
          editing? (= cell-id (:id edit))
          defined? (some? (or (:token cell) (:inherited cell)))
          value (when defined? (dwtf/format-token-value (:value token)))
          reference? (and defined? (token-reference? (:value token)))
          resolved-value (when (and reference? (not (:shadowed? cell)))
                           (resolved-value-label token resolved-tokens))
          displayed-value (or resolved-value value)
          ;; Build the library-wide list only when this cell needs it.
          resolved-reference-options
          #(matrix-data/with-resolved-values (if options-fn (options-fn) reference-options)
             resolved-tokens)
          color-data (when (and defined? (= :color (:type token)))
                       (color-picker-data displayed-value))
          value-title (if resolved-value
                        (str resolved-value " · " value)
                        value)
          choices (get token-choice-values (:type token))]
      (cond
        (and choices (or defined? editing?))
        [:> choice-value-cell* {:cell cell
                                :can-edit? can-edit?
                                :choices choices
                                :reference-options (resolved-reference-options)
                                :on-save on-save-choice}]

        editing?
        [:> inline-reference-editor* {:cell cell
                                      :edit edit
                                      :reference-options (resolved-reference-options)
                                      :on-change-value on-change-value
                                      :on-save-value on-save-value
                                      :on-cancel on-cancel}]

        color-data
        [:button {:type "button"
                  :class (stl/css :value-cell :color-value-button)
                  :title value-title
                  :aria-label (str (:name token) " " value-title)
                  :disabled (not can-edit?)
                  :on-click #(on-open-color % cell displayed-value value
                                            (resolved-reference-options))}
         [:span {:class (stl/css :color-swatch)
                 :style #js {:backgroundColor (:color color-data)}}]
         (if reference?
           [:*
            [:span {:class (stl/css :color-value-hex)}
             (:color color-data)]
            [:span {:class (stl/css :reference-value-text)}
             (str "(" value ")")]]
           [:*
            [:span {:class (stl/css :color-value-hex)}
             (:color color-data)]
            [:span {:class (stl/css :color-value-divider)
                    :aria-hidden true}]
            [:span {:class (stl/css :color-value-opacity)}
             (color-opacity-label (:opacity color-data) expanded)]])
         (when (:overridden? cell)
           [:span {:class (stl/css :override-warning)
                   :title (override-title cell)}
            [:> icon* {:icon-id i/msg-warning :size "s"}]])]

        defined?
        [:div {:class (stl/css :value-cell)
               :title value-title}
         [:button {:type "button"
                   :class (stl/css :value-edit-button)
                   :disabled (not can-edit?)
                   :on-pointer-down #(on-start-edit % cell)}
          (if resolved-value
            [:*
             [:span {:class (stl/css :resolved-value-text)} resolved-value]
             [:span {:class (stl/css :reference-value-text)} value]]
            [:span {:class (stl/css :value-text)} value])
          (when (:overridden? cell)
            [:span {:class (stl/css :override-warning)
                    :title (override-title cell)}
             [:> icon* {:icon-id i/msg-warning :size "s"}]])]]

        :else
        [:button {:type "button"
                  :class (stl/css :empty-cell :empty-cell-button)
                  :disabled (or (not can-edit?) (nil? (:set-id cell)))
                  :aria-label (tr "workspace.tokens.matrix.set-value"
                                  (:name token)
                                  (-> cell :variant :name))
                  :title (tr "workspace.tokens.matrix.unset")
                  :on-pointer-down #(on-start-edit % cell)}
         "—"]))
    [:div {:class (stl/css :empty-cell)} "—"]))

(defn use-inline-edit
  "The inline value editor of the matrix cells: the edit in progress and
  the handlers `token-value-cell*` takes."
  [tokens-lib active-axis can-edit? panel-ref]
  (let [inline-edit* (mf/use-state nil)

        start-inline-edit
        (mf/use-fn
         (mf/deps active-axis can-edit? inline-edit*)
         (fn [event {:keys [set-id] :as cell}]
           (let [token (cell-token cell)
                 defined? (some? (:token cell))]
             (when (and can-edit? token set-id)
               (dom/prevent-default event)
               (dom/stop-propagation event)
               (if (contains? modal-editor-token-types (:type token))
                 (let [{:keys [modal]} (dwta/get-token-properties token)
                       {:keys [key fields]} modal
                       modal-token (if defined?
                                     token
                                     (select-keys token [:name :type :value :description]))]
                   (reset! inline-edit* nil)
                   (st/emit!
                    (modal/show key {:position :center
                                     :owner-bounds (let [rect (.getBoundingClientRect (mf/ref-val panel-ref))]
                                                     {:top (.-top rect) :left (.-left rect)
                                                      :right (- js/window.innerWidth (.-right rect))
                                                      :bottom (- js/window.innerHeight (.-bottom rect))})
                                     :fields fields
                                     :action (if defined? "edit" "create")
                                     :selected-token-set-id set-id
                                     :value-only? true
                                     :value-context {:domain (:name active-axis)
                                                     :variant (-> cell :variant :name)}
                                     :token modal-token})))
                 (reset! inline-edit* {:id (cell-edit-id cell)
                                       :value (if (or defined? (:inherited cell))
                                                (dwtf/format-token-value (:value token))
                                                "")
                                       :original-value (when defined? (:value token))
                                       :coercion-value (:value token)
                                       :saving? false
                                       :error nil}))))))

        change-inline-value
        (mf/use-fn
         (mf/deps inline-edit*)
         (fn [value]
           (swap! inline-edit* assoc
                  :value value
                  :error nil)))

        cancel-inline-edit
        (mf/use-fn
         (mf/deps inline-edit*)
         (fn []
           (reset! inline-edit* nil)))

        persist-inline-value
        (mf/use-fn
         (mf/deps inline-edit* tokens-lib)
         (fn [{:keys [set-id] :as cell} raw-value]
           (let [token (cell-token cell)
                 defined-token (:token cell)
                 cell-id (cell-edit-id cell)
                 active? (= cell-id (:id @inline-edit*))
                 value (coerce-inline-value (or (:value defined-token)
                                                (:coercion-value @inline-edit*)
                                                (:value token))
                                            raw-value)
                 value-text (str/trim (dwtf/format-token-value value))
                 original-text (when defined-token
                                 (dwtf/format-token-value (:value defined-token)))
                 missing-reference (first (matrix-data/missing-reference-names
                                           tokens-lib
                                           value-text))
                 validation-error
                 (or (validators/check-empty-value {:value value-text})
                     (validators/check-self-reference (:name token) value-text))
                 error-message
                 (if missing-reference
                   (tr "workspace.tokens.matrix.reference-missing" missing-reference)
                   (when validation-error
                     (or (first (wte/humanize-errors [validation-error]))
                         (tr "errors.generic"))))]
             (cond
               (and defined-token (:reset? cell) (not (-> cell :variant :base?)) (str/blank? value-text))
               (do
                 (reset! inline-edit* nil)
                 (st/emit! (sptm/delete-token-matrix-row [cell])))

               (and (nil? defined-token) (str/blank? value-text))
               (when active?
                 (reset! inline-edit* nil))

               (= value-text original-text)
               (when active?
                 (reset! inline-edit* nil))

               error-message
               (when active?
                 (swap! inline-edit* assoc
                        :saving? false
                        :error error-message))

               :else
               (do
                 (when active?
                   (swap! inline-edit* assoc :saving? true :error nil))
                 (let [undo-group (uuid/next)]
                   (st/emit! (sptm/set-token-matrix-value
                              set-id token value :undo-group undo-group)))
                 (when (= cell-id (:id @inline-edit*))
                   (reset! inline-edit* nil)))))))

        save-inline-raw-value
        (mf/use-fn
         (mf/deps persist-inline-value)
         (fn [event cell value]
           (when event
             (dom/prevent-default event)
             (dom/stop-propagation event))
           (persist-inline-value cell value)))

        save-choice-value
        (mf/use-fn
         (mf/deps persist-inline-value)
         (fn [event cell value]
           (dom/prevent-default event)
           (dom/stop-propagation event)
           (persist-inline-value cell value)))

        open-inline-color
        (mf/use-fn
         (mf/deps persist-inline-value)
         (fn [event cell displayed-value raw-value reference-options]
           (when-let [data (color-picker-data displayed-value)]
             (dom/prevent-default event)
             (dom/stop-propagation event)
             (let [{:keys [x y]} (dom/get-client-position event)
                   reference-name (first (cto/find-token-value-references raw-value))]
               (modal/show!
                :colorpicker
                {:x x
                 :y y
                 :position :right
                 :origin :sidebar
                 :disable-gradient true
                 :disable-image true
                 :data data
                 :applied-token reference-name
                 :reference-tokens reference-options
                 :on-reference-accept #(persist-inline-value cell %)
                 :on-accept (fn [color]
                              (when-let [value (color-picker-value displayed-value color)]
                                (persist-inline-value cell value)))})))))]
    {:inline-edit* inline-edit*
     :on-start-edit start-inline-edit
     :on-change-value change-inline-value
     :on-save-value save-inline-raw-value
     :on-save-choice save-choice-value
     :on-open-color open-inline-color
     :on-cancel cancel-inline-edit}))
