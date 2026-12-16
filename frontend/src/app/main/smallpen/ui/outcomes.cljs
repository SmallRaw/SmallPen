(ns app.main.smallpen.ui.outcomes
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.uuid :as uuid]
   [app.main.refs :as refs]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(defn supported?
  [interaction]
  (and (= :navigate (:action-type interaction))
       (#{:click :after-delay} (:event-type interaction))))

(defn normalize
  [interaction]
  (if (and (supported? interaction) (:destination interaction))
    interaction
    (dissoc interaction :result :outcomes)))

;; HTML navigation addresses pages. Nested frames cannot survive a round trip.
(defn get-targets
  [{:keys [pages pages-index]}]
  (vec (for [id pages
             :let [{:keys [objects name]} (get pages-index id)]
             root (get-in objects [uuid/zero :shapes])
             :let [frame (get objects root)]
             :when (and (= :frame (:type frame)) (not (:hide-in-viewer frame)))]
         {:value (str root) :label (str name " / " (:name frame))})))

;; Branch numbers refer to document order, never the sorted canvas lanes.
;; Zero is the default destination, the other slots are in :outcomes.
(defonce selected-branch (atom nil))

(defn retarget
  [interaction slot destination]
  (if (zero? slot)
    (assoc interaction :destination destination)
    (assoc-in interaction [:outcomes (dec slot) :destination] destination)))

(defn- remove-branch
  [interaction slot]
  (let [items (:outcomes interaction)
        i (max 0 (dec slot))
        remaining (into (subvec items 0 i) (subvec items (inc i)))]
    (cond-> interaction
      (zero? slot) (assoc :result (:label (first items)) :destination (:destination (first items)))
      (seq remaining) (assoc :outcomes remaining)
      (empty? remaining) (dissoc :outcomes))))

(defn- result-names
  [interaction]
  (into #{(or (:result interaction) (tr "smallpen.preview.default"))}
        (map :label) (:outcomes interaction)))

(mf/defc link-options*
  [{:keys [children]}]
  [:div {:class (stl/css :results)} children])

(mf/defc add-result*
  [{:keys [interaction destination change cancel]}]
  (let [data (mf/deref refs/workspace-data)
        targets (mf/with-memo [data] (get-targets data))
        name* (mf/use-state "")
        target (mf/use-state (str destination))
        label (str/trim @name*)
        duplicate? (contains? (result-names interaction) label)
        ready? (and (seq label) (not duplicate?) (some #(= (:value %) @target) targets))]
    [:div {:class (stl/css :results)}
     [:strong (tr "smallpen.preview.add")]
     [:input {:aria-label (tr "smallpen.preview.new-name")
              :placeholder (tr "smallpen.preview.label")
              :auto-focus true :value @name*
              :on-change #(reset! name* (.. % -target -value))
              :on-key-down (fn [e]
                             (dom/stop-propagation e)
                             (when (= "Escape" (.-key e)) (cancel)))}]
     (when duplicate? [:span {:role "alert"} (tr "smallpen.preview.unique")])
     [:select {:value @target :aria-label (tr "workspace.options.interaction-destination")
               :on-change #(reset! target (.. % -target -value))}
      [:option {:value "" :disabled true} (tr "workspace.options.interaction-destination")]
      (for [{:keys [value label]} targets]
        [:option {:key value :value value} label])]
     [:button {:disabled (not ready?)
               :style {:opacity (if ready? 1 0.45)}
               :on-click (fn []
                           (when ready?
                             (let [item {:label label :destination (uuid/parse @target)}]
                               (change #(update % :outcomes (fnil conj []) item))
                               (cancel))))} (tr "labels.save")]
     [:button {:on-click cancel} (tr "labels.cancel")]]))

(mf/defc editor*
  [{:keys [interaction change slot editing?]}]
  (let [data     (mf/deref refs/workspace-data)
        targets  (mf/with-memo [data] (get-targets data))
        outcomes (vec (:outcomes interaction))
        labels   (result-names interaction)
        adding? (mf/use-state false)]
    (if @adding?
      [:> add-result* {:interaction interaction :change change :cancel #(reset! adding? false)}]
    [:div {:class (stl/css :results)}
     (if (some? slot)
       [:strong (tr "smallpen.preview.label")]
       [:strong (tr "smallpen.preview.results")])
     (for [[i {:keys [label destination]}]
           (map-indexed vector (cons {:label (:result interaction) :destination (:destination interaction)} outcomes))
           :when (or (nil? slot) (= slot i))]
       [:div {:key (str i "-" label)}
        [:input {:aria-label (tr "smallpen.preview.label")
                 :placeholder (tr "smallpen.preview.default")
                 :default-value (or label "")
                 :on-key-down (fn [e]
                                (dom/stop-propagation e)
                                (when (= "Enter" (.-key e)) (.blur (.-target e))))
                 :on-blur (fn [e]
                            (let [input (.-target e)
                                  value (str/trim (.-value input))]
                              (cond
                                (= value label) (set! (.-value input) value)
                                (or (contains? labels value) (and (pos? i) (empty? value)))
                                (do (set! (.-value input) (or label ""))
                                    (.setCustomValidity input (tr "smallpen.preview.unique"))
                                    (.reportValidity input)
                                    (.setCustomValidity input ""))
                                (pos? i) (change #(assoc-in % [:outcomes (dec i) :label] value))
                                :else (change #(if (empty? value) (dissoc % :result) (assoc % :result value))))))}]
        (when (seq outcomes)
          [:button {:title (tr "labels.remove")
                    :on-click (fn []
                                (when (some? slot) (reset! selected-branch nil))
                                (change #(remove-branch % i)))} "×"])
        (when (or (seq outcomes) (some? slot))
          [:select {:value (str destination)
                    :aria-label (tr "workspace.options.interaction-destination")
                    :on-change (fn [e]
                                 (let [id (uuid/parse (.. e -target -value))]
                                   (change #(retarget % i id))))}
           (for [{:keys [value label]} targets]
             [:option {:key value :value value} label])])])
     (if (some? slot)
       [:button {:on-click #(reset! selected-branch nil)} (tr "labels.close")]
       (when-not editing? [:button {:on-click #(reset! adding? true)} "+ " (tr "smallpen.preview.add")]))])))
