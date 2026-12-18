(ns app.main.smallpen.ui.route-rows
  (:require
   [app.common.files.helpers :as cfh]
   [app.common.uuid :as uuid]))

(defn- bottom [r] (+ (:y r) (:height r)))
(defn- right [r] (+ (:x r) (:width r)))
(defn- middle [r] (+ (:x r) (/ (:width r) 2)))

(defn rows
  "Merge vertically overlapping boards into bands. The gaps between
  consecutive bands are safe for horizontal segments."
  [objects]
  (->> (get-in objects [uuid/zero :shapes])
       (keep #(when (cfh/root-frame? objects %) (get-in objects [% :selrect])))
       (sort-by :y)
       (reduce (fn [bands r]
                 (let [last-band (peek bands)]
                   (if (and last-band (<= (:y r) (:end last-band)))
                     (conj (pop bands) (-> last-band
                                           (update :end max (bottom r))
                                           (update :boards conj r)))
                     (conj bands {:start (:y r) :end (bottom r) :boards [r]}))))
               [])))

(defn- gutter
  "Project the preferred vertical track onto the nearest free interval."
  [boards x pad]
  (let [free? (fn [v] (not-any? #(< (- (:x %) pad) v (+ (right %) pad)) boards))]
    (if (free? x)
      x
      (->> boards
           (mapcat #(vector (- (:x %) pad) (+ (right %) pad)))
           (filter free?)
           (apply min-key #(abs (- x %)))))))

(defn- bend
  [[x y] [tx ty]]
  (let [dx (- tx x)
        dy (- ty y)
        k (min 0.5 (/ 10 (max 1 (+ (abs dx) (abs dy)))))]
    (str (+ x (* k dx)) "," (+ y (* k dy)))))

(defn- rounded
  [points zoom]
  (let [points (dedupe (map (fn [[x y]] [(* zoom x) (* zoom y)]) points))
        [x y] (first points)
        [tx ty] (last points)]
    (str "M" x "," y
         (apply str (for [[a [bx by :as b] c] (partition 3 1 points)]
                      (str " L" (bend b a) " Q" bx "," by " " (bend b c))))
         " L" tx "," ty)))

(defn route
  "Cross each intermediate band through a free gutter. Work in canvas
  coordinates so zoom changes neither the row order nor the chosen gaps."
  [bands board source target zoom i n start-y]
  (let [from (first (keep-indexed #(when (<= (:start %2) (:y board) (:end %2)) %1) bands))
        to   (first (keep-indexed #(when (<= (:start %2) (:y target) (:end %2)) %1) bands))]
    (when (and from to (not= from to))
      (let [down? (< from to)
            step (if down? 1 -1)
            pad (if down? 60 30)
            x (if down? (middle source) (right source))
            y (if down? (/ start-y zoom) (+ (:y source) (/ (:height source) 2)))
            tx (+ (:x target) (* (:width target) (if down? 0.76 0.25)))
            ty (if down? (:y target) (bottom target))
            start-x (if down? x (+ (right board) pad))
            gaps (for [j (range from to step)
                       :let [k (min j (+ j step))
                             a (:end (bands k))
                             b (:start (bands (inc k)))]]
                   (+ a (* (- b a) (if down? (/ (+ 1.4 i) (+ n 2.4)) 0.8))))
            tracks (mapv (fn [j]
                           (let [boards (:boards (bands j))]
                             (if down?
                               (gutter boards tx pad)
                               ;; Long returns stay outside the forward paths.
                               (- (reduce min (:x target) (map :x boards)) pad))))
                         (range (+ from step) to step))
            points (concat [[x y] [start-x y]]
                           (mapcat (fn [a b gy] [[a gy] [b gy]])
                                   (cons start-x tracks) (conj tracks tx) gaps)
                           [[tx ty]])
            [ax bx gy] (apply max-key (fn [[a b]] (abs (- b a)))
                              (map vector (cons start-x tracks) (conj tracks tx) gaps))]
        {:x (* zoom x) :y (* zoom y) :tx (* zoom tx) :ty (* zoom ty)
         :cx (* zoom 0.5 (+ ax bx)) :lane (* zoom gy)
         :angle (if down? 180 0) :kind (if down? "cross-row" "return")
         :points (mapv (fn [[px py]] [(* zoom px) (* zoom py)]) points)
         :path (rounded points zoom)}))))
