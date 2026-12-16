(ns app.main.smallpen.preview
  (:require
   [app.common.files.helpers :as cfh]
   [app.main.data.viewer :as dv]
   [app.main.store :as st]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]))

;; A viewer crosses canvas routes (which tear down :viewer). Only retain
;; session data until the file's viewer unmounts, never edit the document.
(defonce session (atom {}))

(defn choices
  [{:keys [result destination outcomes]}]
  (let [default (tr "smallpen.preview.default")
        labels  (into #{} (map :label) outcomes)
        label   (or result (first (remove labels (iterate #(str % " ·") default))))]
    (into [{:label label :destination destination}] outcomes)))

(defn action-key
  [shape interaction]
  [(:id shape) (:event-type interaction) (:destination interaction)])

(defn- get-links
  [objects frame]
  (for [id (cons (:id frame) (cfh/get-children-ids objects (:id frame)))
        :let [shape (get objects id)]
        :when (not (or (:hidden shape)
                       (some #(get-in objects [% :hidden]) (cfh/get-parent-ids objects id))))
        interaction (:interactions shape)
        :when (and (:destination interaction) (not= :close-overlay (:action-type interaction)))
        {:keys [label destination]} (choices interaction)]
    {:from (:id frame) :to destination
     :key (action-key shape interaction)
     :edge [(action-key shape interaction) destination label]
     :interaction interaction :source (or (:label interaction) (:name shape))
     :label (if (or (:result interaction) (seq (:outcomes interaction))) label (or (:label interaction) (:name shape)))}))

(defn get-graph
  [{:keys [file pages]}]
  (let [boards (vec (for [id (get-in file [:data :pages])
                          :let [page (get pages id)]
                          frame (:frames page)]
                      {:id (:id frame) :frame frame :objects (:objects page)
                       :name (:name frame) :canvas (:name page)}))
        links  (vec (mapcat #(get-links (:objects %) (:frame %)) boards))]
    {:boards boards
     :by-id (into {} (map (juxt :id identity)) boards)
     :links links
     :outgoing (group-by :from links)
     :starts (mapcat (comp vals :flows) (vals pages))}))

(defn- center-columns
  [positions]
  (let [bottom (reduce max 0 (map second (vals positions)))
        ends   (reduce (fn [acc [x y]] (update acc x (fnil max 0) y)) {} (vals positions))]
    (update-vals positions (fn [[x y]] [x (+ y (/ (- bottom (ends x)) 2))]))))

(defn layout
  "Breadth first columns. Each board appears once, including loops and joins."
  [{:keys [boards by-id outgoing]} start]
  (loop [layer [start] seen #{} column 0 positions {}]
    (if (seq layer)
      (let [seen (into seen layer)
            next-ids (->> layer (mapcat outgoing) (map :to) (filter by-id) (remove seen) distinct vec)
            positions (reduce-kv (fn [acc row id]
                                   (assoc acc id [(+ 48 (* column 280)) (+ 64 (* row 238))]))
                                 positions layer)]
        (recur next-ids seen (inc column) positions))
      (center-columns (reduce-kv (fn [acc i id]
                                   (assoc acc id [(+ 48 (* (+ column (mod i 4)) 280)) (+ 64 (* (quot i 4) 238))]))
                                 positions (vec (remove seen (map :id boards))))))))

(defn arrive
  [{:keys [history cursor pending] :as state} id]
  (let [state (dissoc state :pending :prompt :error)
        match (= id (:to pending))]
    (cond
      (and match (:reset pending)) (assoc state :history [id] :start id :cursor 0 :visited #{})
      (and match (:cursor pending)) (assoc state :cursor (:cursor pending))
      :else
      (cond-> state
        (and match (:edge pending)) (update :visited (fnil conj #{}) (:edge pending))
        (not= id (get history cursor))
        (assoc :history (conj (subvec (or history []) 0 (inc (or cursor -1))) id)
               :start (or (:start state) id)
               :cursor (inc (or cursor -1)))))))

(defn navigate
  [id & [options]]
  (let [{:keys [history cursor pending]} @session]
    (when-not pending
      (if-not (some #(some (fn [frame] (= (:id frame) id)) (:frames %))
                    (vals (get-in @st/state [:viewer :pages])))
        (swap! session assoc :error true :prompt nil)
        (do
          (swap! session assoc :pending (assoc options :to id) :prompt nil)
          (if (= id (get history cursor))
            (swap! session arrive id)
            (st/emit! (dv/set-nav-scroll (or (:scroll options) 0))
                      (dv/go-to-frame id (:animation options)))))))))

(defn move
  [step]
  (let [{:keys [cursor history]} @session
        index (loop [i (+ cursor step)]
                (if (and (< 0 i (dec (count history))) (contains? (:transient @session) (get history i)))
                  (recur (+ i step))
                  i))]
    (when-let [id (get history index)]
      (navigate id {:cursor index}))))

(defn follow
  [{:keys [interaction key]} {:keys [destination label]}]
  (when (= :after-delay (:event-type interaction))
    (swap! session update :transient (fnil conj #{}) (get (:history @session) (:cursor @session))))
  (navigate destination {:animation (:animation interaction)
                         :scroll (when (:preserve-scroll interaction)
                                   (dom/get-scroll-pos (dom/get-element "viewer-section")))
                         :edge [key destination label]}))

(defn activate
  [shape interaction]
  (let [key     (action-key shape interaction)
        options (choices interaction)
        choice  (if (seq (:outcomes interaction))
                  (some #(when (= (:label %) (get-in @session [:choices key])) %) options)
                  (first options))
        action  {:key key :interaction interaction :source (or (:label interaction) (:name shape))}]
    (when-not (or (:prompt @session) (:pending @session))
      (if choice
        (follow action choice)
        (swap! session assoc :prompt action)))))
