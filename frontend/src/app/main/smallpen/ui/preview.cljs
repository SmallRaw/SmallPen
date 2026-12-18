(ns app.main.smallpen.ui.preview
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.uuid :as uuid]
   [app.main.data.viewer :as dv]
   [app.main.render :as render]
   [app.main.smallpen.preview :as preview :refer [session]]
   [app.main.store :as st]
   [app.main.ui.context :as ctx]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(defn use-mode
  [enabled]
  (let [state (mf/deref session)
        narrow (mf/use-state (< js/window.innerWidth 960))]
    (mf/with-effect [enabled]
      (when enabled
        (let [resize #(reset! narrow (< js/window.innerWidth 960))]
          (.addEventListener js/window "resize" resize)
          #(.removeEventListener js/window "resize" resize))))
    (when enabled
      (let [mode (:mode state :split)]
        (if (and @narrow (= mode :split)) :play mode)))))

(defn section-style
  [mode]
  (when mode
    #js {:position "absolute"
         :top 52 :bottom 48 :right 0
         :left (if (= mode :split) (str (:divider @session 54) "%") 0)
         :visibility (when (= mode :flow) "hidden")
         :height "auto" :background "#e5e7eb"}))

(defn- locate
  [id]
  (when-let [el (dom/get-element (str "board-" id))]
    (.scrollIntoView el #js {:block "nearest" :inline "nearest"})))

(mf/defc board*
  [{:keys [board position current selected on-select on-play]}]
  (let [{:keys [frame objects id name canvas]} board
        holder (mf/use-ref)
        visible (mf/use-state false)]
    (mf/with-effect []
      (let [observer (js/IntersectionObserver.
                      (fn [entries] (reset! visible (.-isIntersecting (aget entries 0)))))]
        (.observe observer (mf/ref-val holder))
        #(.disconnect observer)))
    [:button {:class (stl/css :board) :ref holder :id (str "board-" id)
              :style {:left (first position) :top (second position)}
              :title (str canvas " / " name)
              :aria-current current :aria-pressed selected
              :on-click on-select :on-double-click on-play
              :on-key-down #(when (= "Enter" (.-key %)) (on-play))}
     [:span name]
     [:div (when @visible
             [:& (mf/provider ctx/is-render?) {:value true}
              [:& render/frame-svg {:frame frame :objects objects}]])]
     (when current [:small (tr "smallpen.preview.current")])]))

(mf/defc connector*
  [{:keys [positions visited group index by-id start]}]
  (let [{:keys [from to]} (first group)
        label             (str/join " / " (map :label group))
        [x y]             (get positions from)
        [tx ty]           (get positions to)
        [x1 y1]           (or start [(+ x 146) (+ y 90)])
        y2                (+ ty 90)
        bend              (+ x1 (min 65 (max 24 (/ (- tx x1) 2))))
        active            (boolean (some #(contains? visited (:edge %)) group))
        forward           (> tx x)
        below             (> y ty)
        lane              (if below (+ y 221) (- y 39))
        end-y             (if below (+ ty 184) ty)
        path              (if forward
                            (str "M" x1 "," y1 " C" bend "," y1 " " (- tx 65) "," y2 " " tx "," y2)
                            (str "M" x1 "," y1 " h20 V" lane " H" (+ tx 110) " V" end-y))]
    [:g {:key index :data-active active}
     [:path {:d path :stroke-dasharray (when-not forward "5 4") :fill "none" :stroke-width (if active 2.6 1.5)}]
     [:path {:d (if forward
                  (str "M" tx "," y2 " l-7,-4 v8 Z")
                  (str "M" (+ tx 110) "," end-y (if below " l-4,7 h8 Z" " l-4,-7 h8 Z")))}]
     [:text {:x (if forward (- tx 12) (+ x 146)) :y (if forward (- y2 10) (- lane 6)) :text-anchor "end"}
      (when-not forward (str (get-in by-id [from :name]) " · "))
      (if (> (count label) 16) (str (subs label 0 15) "…") label)
      (when-not forward (str " → " (get-in by-id [to :name])))]]))

(mf/defc decision-group*
  {::mf/private true}
  [{:keys [positions visited links offset by-id]}]
  (let [first-link (first links)
        from       (:from first-link)
        [x y]      (get positions from)
        dx         (+ x 182)
        dy         (+ y 90 (* offset 34))
        active     (boolean (some #(contains? visited (:edge %)) links))
        points     (str dx "," (- dy 10) " " (+ dx 10) "," dy " " dx "," (+ dy 10) " " (- dx 10) "," dy)]
    [:g {:data-decision "true" :data-active active}
     [:line {:x1 (+ x 146) :y1 (+ y 90) :x2 (- dx 10) :y2 dy
             :stroke-width (if active 2.4 1.5)}]
     [:polygon {:points points}]
     [:title (:source first-link)]
     (for [[j group] (map-indexed vector (vals (group-by :to links)))
           :when (contains? positions (:to (first group)))]
       [:> connector* {:key j :positions positions :visited visited :group group
                       :index j :by-id by-id :start [(+ dx 10) dy]}])]))

(mf/defc graph*
  [{:keys [graph current state]}]
  (let [{:keys [boards links by-id outgoing]} graph
        {:keys [visited start]} state
        positions (mf/with-memo [graph start] (preview/layout graph (or start current)))
        panel (mf/use-ref)
        auto-scale (mf/use-state 1)
        manual (mf/use-state nil)
        scale (or @manual @auto-scale)
        selected (mf/use-state nil)
        query (mf/use-state "")
        drag (mf/use-var nil)
        play       (fn [id]
                     (when (= (:mode @session) :flow) (swap! session assoc :mode :play))
                     (preview/navigate id))
        extent     (fn [axis margin] (+ margin (reduce max 0 (map axis (vals positions)))))
        plain      (remove #(seq (get-in % [:interaction :outcomes])) links)
        branching  (filter #(seq (get-in % [:interaction :outcomes])) links)
        decisions  (->> (group-by :from branching)
                        (mapcat (fn [[_ board-links]]
                                  (let [groups (vals (group-by :key board-links))
                                        mid    (/ (dec (count groups)) 2)]
                                    (map-indexed (fn [idx group] {:links group :offset (- idx mid)}) groups)))))]
    (mf/with-effect [positions]
      (let [el (mf/ref-val panel)
            fit (fn []
                  (reset! auto-scale (max 0.55 (min 1 (/ (.-clientWidth el) (extent first 210))
                                                    (/ (.-clientHeight el) (extent second 245))))))
            observer (js/ResizeObserver. fit)]
        (fit)
        (.observe observer el)
        #(.disconnect observer)))
    (mf/with-effect [current]
      (locate current))
    [:div {:class (stl/css :graph)}
     [:div {:class (stl/css :tools)}
      [:input {:placeholder (tr "smallpen.preview.search") :value @query
               :on-change #(reset! query (.. % -target -value))}]
      (when (seq @query)
        [:div {:class (stl/css :matches)}
         (for [{:keys [name id canvas]} boards
               :when (str/includes? (str/lower (str canvas name)) (str/lower @query))]
           [:button {:key (str id) :on-click #(do (reset! query "") (reset! selected id) (locate id))}
            canvas " / " name])])
      [:button {:on-click #(reset! manual (max 0.25 (- scale 0.1)))} "−"]
      [:button {:on-click #(reset! manual nil)} (str (js/Math.round (* 100 scale)) "%")]
      [:button {:on-click #(reset! manual (min 2 (+ scale 0.1)))} "+"]
      [:button {:on-click #(locate current)} (tr "smallpen.preview.center")]]
     [:div {:class (stl/css :scroll) :ref panel
            :on-pointer-down (fn [e]
                               (when-not (.closest (.-target e) "button")
                                 (reset! selected nil)
                                 (.setPointerCapture (.-currentTarget e) (.-pointerId e))
                                 (reset! drag true)))
            :on-lost-pointer-capture #(reset! drag nil)
            :on-pointer-move (fn [e]
                               (when @drag (.scrollBy (.-currentTarget e) (- (.-movementX e)) (- (.-movementY e)))))}
      [:div {:class (stl/css :map)
             :style {:width (extent first 210) :height (extent second 245) :zoom scale}}
       [:svg {:width "100%" :height "100%"}
        (for [[i group] (map-indexed vector (vals (group-by (juxt :from :to) plain)))
              :when (contains? positions (:to (first group)))]
          [:> connector* {:key (str "p-" i) :positions positions :visited visited :group group
                          :index i :by-id by-id}])
        (for [[i {:keys [links offset]}] (map-indexed vector decisions)
              :when (and (contains? positions (:from (first links)))
                         (some #(contains? positions (:to %)) links))]
          [:> decision-group* {:key (str "d-" i) :positions positions :visited visited
                               :links links :offset offset :by-id by-id}])]
       (for [board boards :let [id (:id board)]]
         [:> board* {:key (str id) :position (get positions id) :board board
                     :current (= current id) :selected (= id @selected)
                     :on-select #(reset! selected id) :on-play #(play id)}])]]
     (when-let [board (get by-id @selected)]
       [:div {:class (stl/css :details)}
        [:button {:on-click #(reset! selected nil)} "×"]
        [:strong (:canvas board) " / " (:name board)]
        (for [[i {:keys [label to source]}] (map-indexed vector (get outgoing @selected))]
          [:div {:key i} (when (not= source label) (str source " · ")) label " → " (get-in by-id [to :name] (tr "smallpen.preview.missing"))])
        [:button {:on-click #(play @selected)} (tr "smallpen.preview.open")]])]))

(mf/defc simulator*
  [{:keys [graph state current]}]
  (let [links   (get-in graph [:outgoing current])
        delayed (->> links
                     (filter #(= :navigate (get-in % [:interaction :action-type])))
                     (mapcat #(get-in graph [:outgoing (:to %)]))
                     (filter #(= :after-delay (get-in % [:interaction :event-type]))))
        actions (->> (concat links delayed)
                     (filter #(seq (get-in % [:interaction :outcomes])))
                     (group-by :key) vals (map first))]
    (when (seq actions)
      [:div {:class (stl/css :simulator)}
       (for [{:keys [key interaction source]} actions]
         [:label {:key (str key)}
          (tr "smallpen.preview.simulate") " · " source
          [:select {:value (get-in state [:choices key] "")
                    :on-change #(swap! session assoc-in [:choices key] (.. % -target -value))}
           [:option {:value ""} (tr "smallpen.preview.ask")]
           (for [{:keys [label]} (preview/choices interaction)]
             [:option {:key label :value label} label])]])])))

(mf/defc chrome*
  [{:keys [data current mode page-id interactions-mode can-edit]}]
  (let [graph (mf/with-memo [data] (preview/get-graph data))
        state (mf/deref session)
        {:keys [prompt cursor history start error visited]} state
        dialog (mf/use-ref)
        shown (= :show interactions-mode)
        set-mode #(swap! session assoc :mode %)
        resize #(swap! session assoc :divider (max 26 (min 74 %)))]
    (mf/with-layout-effect [prompt]
      (when prompt
        (.showModal (mf/ref-val dialog))
        nil))
    (mf/with-layout-effect [current]
      (when current (swap! session preview/arrive current)))
    [:div {:class (stl/css :chrome) :data-mode (name mode)}
     [:div {:class (stl/css :top)}
      (when can-edit
        [:button {:on-click #(st/emit! (dv/go-to-workspace page-id))} "‹ " (tr "smallpen.preview.design")])
      [:select {:aria-label (tr "smallpen.preview.start") :value (str (or start current))
                :on-change #(preview/navigate (uuid/parse (.. % -target -value)) {:reset true})}
       (for [{:keys [id name]} (:boards graph)
             :let [flow (some #(when (= id (:starting-frame %)) (:name %)) (:starts graph))]]
         [:option {:key (str id) :value (str id)} (if flow (str "▶ " flow " · " name) name)])]
      [:div {:class (stl/css :tabs)}
       (for [[value label] [[:play (tr "smallpen.preview.play")] [:flow (tr "smallpen.preview.flow")] [:split (tr "smallpen.preview.split")]]]
         [:button {:key (name value) :aria-pressed (= value mode) :on-click #(set-mode value)} label])]
      [:button {:aria-pressed shown :on-click #(st/emit! (dv/set-interactions-mode (if shown :show-on-click :show)))}
       (tr "smallpen.preview.hotspots")]
      [:button {:on-click #(st/emit! dv/zoom-to-fit)} (tr "smallpen.preview.fit")]
      [:button {:on-click #(st/emit! dv/toggle-fullscreen)} (tr "smallpen.preview.full")]
      [:button {:title (tr "smallpen.preview.classic") :on-click #(set-mode :classic)} "•••"]]
     (when (not= mode :play)
       [:div {:class (stl/css :pane) :style {:width (if (= mode :flow) "100%" (str (:divider state 54) "%"))}}
        [:> graph* {:graph graph :state state :current current}]
        (when (= mode :split)
          [:button {:class (stl/css :divider) :aria-label (tr "smallpen.preview.resize")
                    :on-pointer-down #(.setPointerCapture (.-currentTarget %) (.-pointerId %))
                    :on-pointer-move #(when (.hasPointerCapture (.-currentTarget %) (.-pointerId %))
                                        (resize (* 100 (/ (.-clientX %) js/window.innerWidth))))
                    :on-key-down #(case (.-key %)
                                    "ArrowLeft" (resize (- (:divider state 54) 2))
                                    "ArrowRight" (resize (+ (:divider state 54) 2))
                                    nil)}])])
     [:div {:class (stl/css :bottom)}
      [:button {:disabled (not (pos? cursor)) :title (tr "smallpen.preview.back") :on-click #(preview/move -1)} "←"]
      [:button {:disabled (>= (inc cursor) (count history)) :title (tr "smallpen.preview.forward") :on-click #(preview/move 1)} "→"]
      [:button {:on-click #(preview/navigate start {:reset true})} "↻ " (tr "smallpen.preview.restart")]
      [:span (if error (tr "smallpen.preview.missing")
                 (str/join "  ›  " (map #(get-in graph [:by-id % :name]) (take-last 4 (take (inc cursor) history)))))]
      (when (not= mode :flow) [:> simulator* {:graph graph :state state :current current}])
      [:small (tr "smallpen.preview.visited") " " (count visited)]]
     (when prompt
       [:dialog {:ref dialog :class (stl/css :dialog)
                 :aria-label (tr "smallpen.preview.choose")
                 :on-cancel #(swap! session dissoc :prompt)
                 :on-key-down (fn [event]
                                (dom/stop-propagation event)
                                (when (= "Escape" (.-key event))
                                  (swap! session dissoc :prompt)))}
        [:button {:auto-focus true :aria-label (tr "labels.close")
                  :on-click #(swap! session dissoc :prompt)} "×"]
        [:strong (tr "smallpen.preview.choose") " · " (:source prompt)]
        (for [{:keys [label destination] :as option} (preview/choices (:interaction prompt))]
          [:button {:key label :on-click #(preview/follow prompt option)}
           label " → " (get-in graph [:by-id destination :name] (tr "smallpen.preview.missing"))])])]))
