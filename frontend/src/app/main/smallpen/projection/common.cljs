;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.common
  (:require
   [app.common.uuid :as uuid]))

(defn lookup
  [data key]
  (or (get data key)
      (when (string? key)
        (get data (keyword key)))))

(defn runtime-id
  [snapshot kind & stable-path]
  (let [value (reduce lookup (get-in snapshot [:runtime kind]) stable-path)]
    (when-not (string? value)
      (throw (ex-info (str "SmallPen runtime id is missing: "
                           kind " " (pr-str (vec stable-path)))
                      {:kind kind :stable-path (vec stable-path)})))
    (uuid/parse value)))

(defn referenced-asset
  [snapshot reference]
  (if (map? reference)
    (let [package-id (lookup reference "packageId")
          asset-id   (lookup reference "assetId")
          owner      (if (= package-id (get-in snapshot [:manifest :packageId]))
                       snapshot
                       (some (fn [library]
                               (when (= package-id
                                        (get-in library [:manifest :packageId]))
                                 library))
                             (:libraries snapshot)))]
      (when-not owner
        (throw (ex-info (str "SmallPen Library is unavailable: " package-id)
                        {:type :validation
                         :code :missing-smallpen-library
                         :package-id package-id})))
      {:asset-id asset-id
       :file-id  (-> owner :runtime :file uuid/parse)
       :owner    owner})
    {:asset-id reference
     :file-id  (-> snapshot :runtime :file uuid/parse)
     :owner    snapshot}))

(defn parent-index
  [nodes]
  (reduce-kv
   (fn [index _ {:keys [children id]}]
     (reduce #(assoc %1 %2 id) index children))
   {}
   nodes))

(defn presentation-root-ids
  [{:keys [rootId rootIds]}]
  (if (some? rootIds)
    rootIds
    [rootId]))

(defn node-runtime-id
  "Resolve one node's runtime UUID. node-path is the runtime lookup prefix:
  [:nodes screen-id presentation-id] for Screen nodes, or
  [:componentNodes component-id variant-id] for Component Set variant nodes."
  [snapshot node-path node-id]
  (apply runtime-id snapshot (conj (vec node-path) node-id)))

(defn screen-plugin-data
  [screen-id presentation-id node-id]
  {:smallpen
   {"node-id" node-id
    "presentation-id" presentation-id
    "screen-id" screen-id}})

(defn subtree-nodes
  "The nodes reachable from root-id, keyed by id."
  [nodes root-id]
  (letfn [(walk [acc node-id]
            (if-let [node (lookup nodes node-id)]
              (reduce walk (assoc acc node-id node) (:children node))
              acc))]
    (walk {} root-id)))

(defn component-entries
  [snapshot]
  (->> (get-in snapshot [:manifest :entries :components])
       (map #(lookup (:entries snapshot) %))))

(defn component-index
  "Components stored in Penpot's located main-instance form. A Component Set
  file carries no top-level :id and is indexed by component-set-index instead."
  [snapshot]
  (->> (component-entries snapshot)
       (remove #(sequential? (:componentSets %)))
       (filter :id)
       (map (juxt :id identity))
       (into {})))
