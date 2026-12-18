(ns app.main.smallpen.ui.result-links
  (:require
   [app.common.data :as d]
   [app.common.files.helpers :as cfh]
   [app.common.geom.point :as gpt]
   [app.common.types.shape-tree :as ctst]
   [app.common.types.shape.interactions :as ctsi]
   [app.main.data.workspace :as dw]
   [app.main.data.workspace.interactions :as dwi]
   [app.main.refs :as refs]
   [app.main.smallpen.ui.outcomes :as outcomes]
   [app.main.smallpen.ui.route-rows :as rr]
   [app.main.store :as st]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(defn- center-x
  [rect]
  (+ (:x rect) (/ (:width rect) 2)))

(defn- bottom
  [rect]
  (+ (:y rect) (:height rect)))

(defn- branch-path
  [x y tx ty lane]
  (let [dx (- tx x)
        radius (min 18 (/ (abs dx) 2))
        offset (if (neg? dx) (- radius) radius)]
    (if (< (abs dx) 16)
      (str "M" x "," y " h20 q12,0 12,12 V" (- lane 12)
           " q0,12 -12,12 H" (+ tx 10) " q-10,0 -10,-10 V" ty)
      (str "M" x "," y " V" (- lane radius)
           " Q" x "," lane " " (+ x offset) "," lane
           " H" (- tx offset) " Q" tx "," lane " " tx "," (- lane radius)
           " V" ty))))

(defn- right [rect]
  (+ (:x rect) (:width rect)))

(defn- board-rect [objects shape]
  (or (:selrect (cfh/get-root-frame objects (:id shape)))
      (:selrect shape)))

(defn- return? [board rect]
  (and (<= (center-x rect) (center-x board))
       (< (:y board) (bottom rect))
       (< (:y rect) (bottom board))))

(defn return-lanes
  "Stack overlapping returns above the row in source order."
  [objects shapes]
  (->> (for [shape shapes
             :let [board (board-rect objects shape)]
             [index interaction] (d/enumerate (:interactions shape))
             :let [rect (get-in objects [(:destination interaction) :selrect])]
             :when (and rect (= :navigate (:action-type interaction))
                        (empty? (:outcomes interaction)) (return? board rect))]
         {:key [(:id shape) index] :x (:x board) :row (:y board)})
       (group-by :row)
       vals
       (mapcat #(map-indexed (fn [i item] [(:key item) i]) (sort-by :x %)))
       (into {})))

(defn- single-route
  [source board rect zoom level]
  (let [x  (* zoom (right source))
        y  (* zoom (+ (:y source) (/ (:height source) 2)))
        tx (* zoom (:x rect))]
    (cond
      (return? board rect)
      (let [bend (+ (* zoom (right board)) 13)
            tx   (* zoom (+ (:x rect) (* (if (= board rect) 0.66 0.85) (:width rect))))
            ty   (* zoom (:y rect))
            lane (- (* zoom (min (:y board) (:y rect))) 54 (* 30 level))
            r    (min 12 (/ (- bend tx) 2) (- bend x) (/ (- y lane) 2))]
        {:x x :y y :tx tx :ty ty :angle 180 :kind "return"
         :cx (- bend (min 64 (/ (- bend tx) 2))) :lane lane
         :path (str "M" x "," y " H" (- bend r) " Q" bend "," y " " bend "," (- y r)
                    " V" (+ lane r) " Q" bend "," lane " " (- bend r) "," lane
                    " H" (+ tx r) " Q" tx "," lane " " tx "," (+ lane r) " V" ty)})

      (and (< x tx) (<= (- (:x rect) (right board)) (:width board))
           (< (* zoom (:y rect)) y (* zoom (bottom rect))))
      {:x x :y y :tx tx :ty y :angle 90 :kind "direct"
       :path (str "M" x "," y " H" tx)}

      (and (< (:x rect) (center-x source) (right rect))
           (or (<= (bottom board) (:y rect)) (<= (bottom rect) (:y board))))
      (let [down? (<= (bottom board) (:y rect))
            x     (* zoom (center-x source))
            y     (* zoom (if down? (bottom source) (:y source)))
            ty    (* zoom (if down? (:y rect) (bottom rect)))]
        {:x x :y y :tx x :ty ty :angle (if down? 180 0) :kind "direct"
         :path (str "M" x "," y " V" ty)}))))

(defn- pointer
  [event]
  (let [matrix (.inverse (.getScreenCTM (.-currentTarget event)))
        p (.matrixTransform (js/DOMPoint. (.-clientX event) (.-clientY event)) matrix)]
    [(.-x p) (.-y p)]))

(defn- use-drag
  []
  (let [drag (mf/use-state nil)
        active? (some? @drag)]
    (mf/with-effect [active?]
      (when active?
        (let [cancel (fn [e]
                       (when (= "Escape" (.-key e))
                         (dom/stop-propagation e)
                         (reset! drag nil)))]
          (.addEventListener js/window "keydown" cancel true)
          (fn [] (.removeEventListener js/window "keydown" cancel true)))))
    drag))

(defn- drop-target
  [objects zoom x y]
  (->> (ctst/get-frames-by-position objects (gpt/point (/ x zoom) (/ y zoom)))
       (filter cfh/root-frame?)
       (remove :hide-in-viewer)
       last))

(defn- link-handlers
  [drag slot objects zoom complete]
  {:on-pointer-down
   (fn [e]
     (dom/stop-propagation e)
     (when (and (zero? (.-button e)) (nil? @drag))
       (.setPointerCapture (.-currentTarget e) (.-pointerId e))
       (reset! drag {:slot slot :start (pointer e) :pointer (.-pointerId e)})))
   :on-pointer-move
   (fn [e]
     (when (= (.-pointerId e) (:pointer @drag))
       (let [[x y] (pointer e)
             [sx sy] (:start @drag)]
         (when (> (js/Math.hypot (- x sx) (- y sy)) 5)
           (swap! drag assoc :end [x y] :target (:selrect (drop-target objects zoom x y)))))))
   :on-lost-pointer-capture #(reset! drag nil)
   :on-pointer-cancel #(reset! drag nil)
   :on-pointer-up
   (fn [e]
     (dom/stop-propagation e)
     (when (= (.-pointerId e) (:pointer @drag))
       (let [{:keys [end start]} @drag
             [x y] (pointer e)
             moved? (or end (> (js/Math.hypot (- x (first start)) (- y (second start))) 5))
             target (when moved?
                      (drop-target objects zoom x y))]
         (reset! drag nil)
         (when (or (not moved?) target)
           (complete (:id target))))))})

(mf/defc drag-preview*
  [{:keys [state zoom]}]
  (when-let [[x y] (:end state)]
    (let [[sx sy] (:start state)]
      [:g {:pointer-events "none"}
       (when-let [rect (:target state)]
         [:rect {:x (* zoom (:x rect)) :y (* zoom (:y rect))
                 :width (* zoom (:width rect)) :height (* zoom (:height rect))
                 :fill "#008b80" :fill-opacity 0.09 :stroke "#008b80" :stroke-width 2}])
       [:path {:d (str "M" sx "," sy " L" x "," y) :stroke "#008b80"
              :stroke-dasharray "4 3" :stroke-width 2}]])))

(defn- append-outcome
  [shape index interaction objects target]
  (let [target-name (get-in objects [target :name])
        label       (outcomes/next-label interaction target-name (tr "smallpen.preview.default"))
        new-slot    (inc (count (:outcomes interaction)))]
    (st/emit! (dwi/update-interaction shape index #(outcomes/add-branch % target label)))
    (reset! outcomes/selected-branch {:id          (:id shape)
                                      :index       index
                                      :slot        new-slot
                                      :focus-label true
                                      :event       (:event-type interaction)
                                      :mode        :edit
                                      :request     (random-uuid)})))

(mf/defc link-ports*
  [{:keys [shape objects zoom]}]
  (let [rect       (:selrect shape)
        viewport   (mf/deref refs/vbox)
        ;; Keep the hit area clear of the 22px ruler and guide handles.
        left-limit (+ 36 (* zoom (:x viewport)))
        top-limit  (+ 36 (* zoom (:y viewport)))
        cx         (* zoom (center-x rect))
        cy         (* zoom (+ (:y rect) (/ (:height rect) 2)))
        drag       (use-drag)
        connect    (fn [destination]
                     (if-not destination
                       (reset! outcomes/selected-branch {:id (:id shape) :mode :connect
                                                         :destination nil :request (random-uuid)})
                       (if-let [[index existing] (outcomes/find-click-navigate (:interactions shape))]
                         (append-outcome shape index existing objects destination)
                         (let [interaction (-> ctsi/default-interaction
                                               (assoc :position-relative-to (:id shape)
                                                      :destination destination)
                                               (ctsi/set-event-type :click shape))]
                           (st/emit! (dwi/add-interaction nil (:id shape) interaction))
                           (reset! outcomes/selected-branch nil)))))]
    [:g {:transform (str "scale(" (/ 1 zoom) ")")}
     (for [[side x y] [["left" (max left-limit (- (* zoom (:x rect)) 13)) cy]
                       ["right" (+ (* zoom (right rect)) 13) cy]
                       ["top" cx (max top-limit (- (* zoom (:y rect)) (if (= :frame (:type shape)) 34 14)))]
                       ["bottom" cx (+ (* zoom (bottom rect)) (if (= :frame (:type shape)) 38 14))]]]
       (let [handlers (link-handlers drag side objects zoom connect)]
         [:g {:key side :data-link-port side :style {:cursor "crosshair"}
              :on-pointer-down (:on-pointer-down handlers)
              :on-pointer-move (:on-pointer-move handlers)
              :on-pointer-up (:on-pointer-up handlers)
              :on-pointer-cancel (:on-pointer-cancel handlers)
              :on-lost-pointer-capture (:on-lost-pointer-capture handlers)}
          [:title (tr "smallpen.preview.port")]
          [:circle {:cx x :cy y :r 10 :fill "#008b80" :stroke "#fff" :stroke-width 1.5}]
          [:path {:d (str "M" (- x 4) "," y "h8 M" x "," (- y 4) "v8")
                  :stroke "white" :stroke-width 2 :pointer-events "none"}]]))
     [:> drag-preview* {:state @drag :zoom zoom}]]))

(mf/defc branch-port*
  {::mf/private true}
  [{:keys [x y active index drag objects zoom on-complete]}]
  (let [hovered  (mf/use-state false)
        accent   (if (or active @hovered) "#008b80" "var(--df-secondary)")
        fill     (if @hovered "#008b80" "#f6fffd")
        ink      (if @hovered "#fff" accent)
        points   (str x "," (- y 11) " " (+ x 11) "," y " " x "," (+ y 11) " " (- x 11) "," y)
        handlers (link-handlers drag :branch objects zoom on-complete)]
    [:g {:data-branch-port index
         :style {:cursor "crosshair"}
         :on-pointer-enter #(reset! hovered true)
         :on-pointer-leave #(reset! hovered false)
         :on-pointer-down (:on-pointer-down handlers)
         :on-pointer-move (:on-pointer-move handlers)
         :on-pointer-up (:on-pointer-up handlers)
         :on-pointer-cancel (:on-pointer-cancel handlers)
         :on-lost-pointer-capture (:on-lost-pointer-capture handlers)}
     [:title (tr "smallpen.preview.branch-port")]
     [:circle {:cx x :cy y :r 14 :fill "transparent"}]
     [:polygon {:points points :fill fill :stroke accent :stroke-width 1.8
                :stroke-linejoin "round" :pointer-events "none"}]
     [:path {:d (str "M" (- x 3.5) "," y "h7 M" x "," (- y 3.5) "v7")
             :stroke ink :stroke-width 1.8 :stroke-linecap "round" :pointer-events "none"}]]))

(mf/defc result-links*
  [{:keys [shape interaction objects zoom selected index level bands]}]
  (let [source      (:selrect shape)
        board       (board-rect objects shape)
        multi?      (seq (:outcomes interaction))
        branchable? (outcomes/supported? interaction)
        hovered     (mf/use-state nil)
        drag        (use-drag)
        edit        (fn [slot target]
                      (st/emit! (dw/select-shape (:id shape)))
                      (reset! outcomes/selected-branch {:id (:id shape) :index index
                                                        :slot (when multi? slot)
                                                        :event (:event-type interaction) :mode :edit
                                                        :request (random-uuid)})
                      (when target
                        (st/emit! (dwi/update-interaction shape index #(outcomes/retarget % slot target)))))
        add-outcome (fn [target]
                      (st/emit! (dw/select-shape (:id shape)))
                      (if target
                        (append-outcome shape index interaction objects target)
                        (reset! outcomes/selected-branch {:id      (:id shape)
                                                          :index   index
                                                          :slot    nil
                                                          :event   (:event-type interaction)
                                                          :mode    :edit
                                                          :request (random-uuid)})))
        selection   (mf/deref outcomes/selected-branch)
        origin      (center-x source)
        active?     (contains? selected (:id shape))
        chosen      (when (and active? (= (:id shape) (:id selection)) (= index (:index selection))
                               (= (:event-type interaction) (:event selection)))
                      (:slot selection))
        start-y     (* zoom (bottom source))
        default     {:destination (:destination interaction)
                     :label (or (:result interaction) (when-not multi? (or (:label interaction) (:name shape))) (tr "smallpen.preview.default"))
                     :slot 0}
        targets     (->> (cons default (map-indexed #(assoc %2 :slot (inc %1)) (:outcomes interaction)))
                         (keep (fn [item]
                                 (when-let [rect (:selrect (get objects (:destination item)))]
                                   (assoc item :rect rect))))
                         (sort-by #(abs (- origin (center-x (:rect %))))))
        baseline    (reduce max (bottom board) (for [{:keys [rect]} targets :when (< (:y rect) (bottom board))] (bottom rect)))
        origin-x    (* zoom origin)
        junction-y  (max (+ (* zoom (bottom source)) (if (= :frame (:type shape)) 46 20))
                         (+ (* zoom baseline) (if (= :frame (:type shape)) 62 38)))
        branch-y    (if multi? (+ junction-y 11) start-y)]
    [:g {:transform (str "scale(" (/ 1 zoom) ")")}
     (when (and multi? (seq targets))
       [:g {:pointer-events "none"}
        [:path {:d (str "M" origin-x "," start-y " V" (- junction-y 11))
                :stroke (if active? "#008b80" "var(--df-secondary)")
                :stroke-width 1.8 :fill "none"}]
        [:circle {:cx origin-x :cy start-y
                  :r 4 :fill "#fff"
                  :stroke (if active? "#008b80" "var(--df-secondary)")
                  :stroke-width 2}]])
     (for [[i {:keys [label rect destination slot]}] (d/enumerate targets)]
       (let [route    (or (when (> (count bands) 1)
                            (rr/route bands board source rect zoom i (count targets) branch-y))
                          (when-not multi? (single-route source board rect zoom (or level 0))))
             x        origin-x
             tx       (* zoom (center-x rect))
             ty       (* zoom (bottom rect))
             lane     (if multi?
                        (+ junction-y 26 (* i 34))
                        (+ (* zoom baseline) 48 (* i 34)))
             focus?   (= (or @hovered chosen) slot)
             color    (cond
                        (or active? focus?) "#008b80"
                        (contains? selected destination) "var(--color-accent-quaternary)"
                        :else "var(--df-secondary)")
             path     (or (:path route) (branch-path x branch-y tx ty lane))
             short    (if (> (count label) 16) (str (subs label 0 15) "…") label)
             width    (+ 24 (reduce + (map #(if (< (.charCodeAt % 0) 128) 7 12) short)))
             dx       (- tx x)
             inset    (min (/ (abs dx) 2) (+ 24 (/ width 2)))
             cx       (if (< (abs dx) (+ width 28))
                        tx
                        (if (neg? dx) (+ tx inset) (- tx inset)))
             tx       (get route :tx tx)
             ty       (get route :ty ty)
             direct?  (= "direct" (:kind route))
             cx       (if direct? (/ (+ (:x route) tx) 2) (get route :cx cx))
             lane     (if direct? (- (/ (+ (:y route) ty) 2) 16) (get route :lane lane))
             handlers (link-handlers drag slot objects zoom #(edit slot %))]
         [:g {:key slot :data-result (when multi? label) :data-route (get route :kind "branch")
              :opacity (if (and active? (some? (or @hovered chosen)) (not focus?)) 0.32 1)
              :on-pointer-enter #(reset! hovered slot)
              :on-pointer-leave #(reset! hovered nil)
              :style {:cursor "pointer"}
              :on-pointer-down (:on-pointer-down handlers)
              :on-pointer-move (:on-pointer-move handlers)
              :on-pointer-up (:on-pointer-up handlers)
              :on-pointer-cancel (:on-pointer-cancel handlers)
              :on-lost-pointer-capture (:on-lost-pointer-capture handlers)}
          [:title (str label " → " (get-in objects [destination :name]))]
          [:path {:d path :stroke "transparent" :stroke-width 12 :fill "none" :pointer-events "stroke"}]
          [:path {:d path :stroke color :stroke-width (if focus? 2.6 1.8)
                  :stroke-dasharray (when (= "return" (:kind route)) "5 4")
                  :fill "none" :pointer-events "none"}]
          [:path {:transform (str "translate(" tx "," ty ") rotate(" (get route :angle 0) ")")
                  :d "M-5,8 L0,1 L5,8" :stroke color :fill "none"
                  :stroke-linecap "round" :stroke-linejoin "round" :stroke-width 2.2}]
          (when-not multi?
            [:circle {:cx (get route :x x) :cy (get route :y start-y)
                      :r 4 :fill "#fff" :stroke color :stroke-width 2}])
          (when (and (or (not direct?) (:label interaction))
                     (or active? focus? (empty? selected)))
            [:g {:transform (str "translate(" cx "," lane ")")}
             [:rect {:x (- (/ width 2)) :y -11 :width width :height 22 :rx 11
                     :fill (if focus? color "#f6fffd") :stroke color}]
             [:text {:y 4 :text-anchor "middle" :font-size 12 :font-weight 600
                     :fill (cond focus? "#fff" active? "#006960" :else "#465665") :pointer-events "none"}
              short]])]))
     (when (and multi? branchable? (seq targets))
       [:> branch-port* {:x origin-x :y junction-y :active active? :index index
                         :drag drag :objects objects :zoom zoom :on-complete add-outcome}])
     [:> drag-preview* {:state @drag :zoom zoom}]]))
