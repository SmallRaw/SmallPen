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

;; Set of selected canvas link items: {:id shape-id :index idx :slot slot}.
(defonce selected-links (atom #{}))

(defn toggle-link
  "Add `link` to `links` when absent, or remove it when present."
  [links link]
  (let [links (or links #{})]
    (if (contains? links link)
      (disj links link)
      (conj links link))))

(defn retarget
  [interaction slot destination]
  (if (zero? slot)
    (assoc interaction :destination destination)
    (assoc-in interaction [:outcomes (dec slot) :destination] destination)))

(defn remove-branches
  "Remove all branch slots in `slots` (0 = default, 1+ = index in :outcomes).
  Returns nil when every branch of the interaction is removed."
  [interaction slots]
  (let [slot-set  (set slots)
        branches  (into [{:label       (:result interaction)
                          :destination (:destination interaction)}]
                        (:outcomes interaction))
        remaining (into []
                        (keep-indexed (fn [idx branch]
                                        (when-not (contains? slot-set idx)
                                          branch)))
                        branches)]
    (when-let [{:keys [label destination]} (first remaining)]
      (let [tail (subvec remaining 1)]
        (cond-> (assoc interaction :destination destination)
          (some? label) (assoc :result label)
          (nil? label)  (dissoc :result)
          (seq tail)    (assoc :outcomes tail)
          (empty? tail) (dissoc :outcomes))))))

(defn remove-branch
  "Remove the branch at slot (0 = default, 1+ = index in :outcomes)."
  [interaction slot]
  (remove-branches interaction #{slot}))

(defn prune-shape-interactions
  "Apply branch removals in `slots-by-index` ({index #{slot ...}}) to
  `interactions`, dropping interactions whose branches are all removed."
  [interactions slots-by-index]
  (into []
        (keep-indexed
         (fn [idx interaction]
           (if-let [slots (get slots-by-index idx)]
             (remove-branches interaction slots)
             interaction)))
        interactions))

(defn- result-names
  ([interaction]
   (result-names interaction (tr "smallpen.preview.default")))
  ([interaction default-label]
   (into #{(or (:result interaction) default-label)}
         (map :label) (:outcomes interaction))))

(defn next-label
  "Return a unique outcome label derived from base-label."
  [interaction base-label default-label]
  (let [used   (result-names interaction default-label)
        base   (str/trim (or base-label ""))
        prefix (if (seq base) base default-label)]
    (if-not (contains? used prefix)
      prefix
      (first (remove used (map #(str prefix " " %) (iterate inc 2)))))))

(defn add-branch
  "Append a new outcome branch pointing to destination with label."
  [interaction destination label]
  (update interaction :outcomes (fnil conj []) {:label label :destination destination}))

(defn find-click-navigate
  "Return [index interaction] for the first click navigation with a destination."
  [interactions]
  (first (keep-indexed (fn [idx item]
                         (when (and (= :click (:event-type item))
                                    (supported? item)
                                    (:destination item))
                           [idx item]))
                       interactions)))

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
  [{:keys [interaction change slot editing? focus-label]}]
  (let [data      (mf/deref refs/workspace-data)
        targets   (mf/with-memo [data] (get-targets data))
        outcomes  (vec (:outcomes interaction))
        labels    (result-names interaction)
        adding?   (mf/use-state false)
        input-ref (mf/use-ref)]
    (mf/with-effect [focus-label slot]
      (when (and focus-label (some? slot))
        (when-let [^js el (mf/ref-val input-ref)]
          (.focus el #js {:preventScroll true})
          (.select el))))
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
        [:input {:ref (when (= slot i) input-ref)
                 :aria-label (tr "smallpen.preview.label")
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
                                (reset! selected-links #{})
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
       [:button {:on-click (fn []
                             (reset! selected-branch nil)
                             (reset! selected-links #{}))} (tr "labels.close")]
       (when-not editing? [:button {:on-click #(reset! adding? true)} "+ " (tr "smallpen.preview.add")]))])))
