;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.tokens
  (:require
   [app.common.data :as d]
   [app.common.types.tokens-lib :as ctob]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [lookup runtime-id]]
   [app.main.smallpen.token-state :as spts]
   [cuerdas.core :as str]))

(defn token-library
  [snapshot]
  (->> (get-in snapshot [:manifest :entries :tokens])
       (map #(lookup (:entries snapshot) %))
       (some #(when (and (vector? (:sets %))
                         (vector? (:themes %)))
                %))))

(def ^:private dtcg-value-key (keyword "$value"))

(def ^:private dtcg-type-key (keyword "$type"))

(def ^:private dtcg-description-key (keyword "$description"))

(def ^:private dtcg-extensions-key (keyword "$extensions"))

(defn- dtcg-token-definitions
  ([value]
   (dtcg-token-definitions value [] nil))
  ([value segments inherited-type]
   (let [declared-type (or (get value dtcg-type-key) inherited-type)]
     (->> value
          (mapcat
           (fn [[key child]]
             (let [segment (name key)]
               (if (or (str/starts-with? segment "$")
                       (not (map? child)))
                 []
                 (let [path     (conj segments segment)
                       smallpen (get-in child [dtcg-extensions-key :smallpen])]
                   (if (contains? child dtcg-value-key)
                     [{:description (get child dtcg-description-key)
                       :id (:id smallpen)
                       :name (str/join "." path)
                       :type (or (get child dtcg-type-key) declared-type)
                       :value (get child dtcg-value-key)}]
                     (dtcg-token-definitions child path declared-type)))))))
          (filter #(and (string? (:id %))
                        (string? (:type %))))
          (vec)))))

(defn snapshot-dtcg-token-definitions
  [snapshot]
  (->> (get-in snapshot [:manifest :entries :tokens])
       (keep #(lookup (:entries snapshot) %))
       (remove #(and (vector? (:sets %))
                     (vector? (:themes %))))
       (mapcat dtcg-token-definitions)
       (vec)))

(defn- penpot-token-value
  "Penpot holds a shadow Token as a vector of shadows with string lengths;
  the Package holds one DTCG shadow object or a list of them. Without this
  Penpot cannot resolve the Token, and applying it does nothing."
  [type value]
  (if (and (= "shadow" type)
           (or (map? value) (sequential? value)))
    (mapv (fn [shadow]
            (let [field #(some (fn [key] (lookup shadow key)) %)]
              {:offset-x (str (or (field ["offsetX" "offset-x" "x"]) 0))
               :offset-y (str (or (field ["offsetY" "offset-y" "y"]) 0))
               :blur (str (or (field ["blur"]) 0))
               :spread (str (or (field ["spread"]) 0))
               :color (str (field ["color"]))
               :inset (true? (field ["inset"]))}))
          (if (map? value) [value] value))
    value))

(defn project-token-parts
  "One Penpot token library from the Form A libraries of `parts`, each
  {:owner snapshot :library library :active-theme-ids ids}: their sets and
  themes in part order (a later set overrides an earlier one by name, as
  Penpot resolves it). A part without an active theme contributes its
  activeSetIds through Penpot's hidden theme."
  [parts]
  (let [token-sets
        (into []
              (mapcat
               (fn [{:keys [owner library]}]
                 (map (fn [{:keys [description id name tokens]}]
                        (ctob/make-token-set
                         {:description description
                          :id (runtime-id owner :tokenSets id)
                          :name name
                          :tokens
                          ;; Canonical token order survives: a plain map literal
                          ;; would reorder sets with more than eight tokens.
                          (into (d/ordered-map)
                                (map (fn [{:keys [description id name type value]}]
                                       [name
                                        (ctob/make-token
                                         {:description description
                                          :id (runtime-id owner :tokens id)
                                          :name name
                                          :type (keyword type)
                                          :value (penpot-token-value type value)})]))
                                tokens)}))
                      (:sets library))))
              parts)
        _ (when (not= (count token-sets)
                      (count (into #{} (map ctob/get-name) token-sets)))
            (throw (ex-info "SmallPen token set names collide between the Foundation and the Product"
                            {:type :validation
                             :code :smallpen-token-set-name-collision
                             :sets (mapv ctob/get-name token-sets)})))
        part-themes
        (mapv (fn [{:keys [owner library]}]
                (let [set-names (into {} (map (juxt :id :name)) (:sets library))]
                  (mapv (fn [{:keys [description externalId group id isSource name setIds]}]
                          [id
                           (ctob/make-token-theme
                            {:description description
                             :external-id externalId
                             :group group
                             :id (runtime-id owner :tokenThemes id)
                             :is-source isSource
                             :name name
                             :sets (set (map #(lookup set-names %) setIds))})])
                        (:themes library))))
              parts)
        active-theme-paths
        (into #{}
              cat
              (map (fn [{:keys [active-theme-ids]} themes]
                     (let [by-id (into {} themes)]
                       (keep #(some-> (lookup by-id %) ctob/get-theme-path)
                             active-theme-ids)))
                   parts
                   part-themes))
        set-names-of (fn [{:keys [library]}]
                       (let [set-names (into {} (map (juxt :id :name)) (:sets library))]
                         (keep #(lookup set-names %) (:activeSetIds library))))
        unthemed-sets (into #{}
                            (comp (remove #(seq (:active-theme-ids %)))
                                  (mapcat set-names-of))
                            parts)
        result (reduce ctob/add-set (ctob/make-tokens-lib) token-sets)
        result (ctob/update-theme
                result
                uuid/zero
                (fn [_]
                  (ctob/make-hidden-theme
                   :sets (if (seq unthemed-sets)
                           unthemed-sets
                           (into #{} (mapcat set-names-of) parts)))))
        result (reduce ctob/add-theme result (into [] (comp cat (map second)) part-themes))]
    (spts/set-active-themes result
                            (cond-> active-theme-paths
                              (or (empty? active-theme-paths) (seq unthemed-sets))
                              (conj ctob/hidden-theme-path)))))

(defn project-token-library
  [snapshot library]
  (project-token-parts [{:owner snapshot
                         :library library
                         :active-theme-ids (:activeThemeIds library)}]))

(defn foundation-token-data
  "What a Product's token manager must not edit (edit_policy.cljs): the
  runtime ids of its Foundation's sets, themes and tokens and the set
  names, as JSON plugin-data."
  [{:keys [owner library]}]
  (js/JSON.stringify
   (clj->js
    {:ids (map str
               (concat (map #(runtime-id owner :tokenSets (:id %)) (:sets library))
                       (map #(runtime-id owner :tokenThemes (:id %)) (:themes library))
                       (for [token-set (:sets library)
                             token (:tokens token-set)]
                         (runtime-id owner :tokens (:id token)))))
     :sets (map :name (:sets library))})))

(defn foundation-token-part
  "The Form A library of the Foundation a Product depends on, with the
  Product's selection of its themes: the Background's `tokenThemes` rows
  (core listTokenThemes), else the dependency's activeThemeIds, else the
  Foundation's own (docs/TOKEN-THEMES.md 3.2)."
  [snapshot]
  (some (fn [{:keys [packageId] :as dependency}]
          (when-let [owner (some #(when (= packageId (get-in % [:manifest :packageId])) %)
                                 (:libraries snapshot))]
            (when-let [library (token-library owner)]
              (let [rows (filter #(= packageId (:packageId %)) (:tokenThemes snapshot))]
                {:owner owner
                 :library library
                 :active-theme-ids
                 (cond
                   (seq rows)
                   (into [] (comp (filter :active) (map :id)) rows)

                   (contains? dependency :activeThemeIds)
                   (:activeThemeIds dependency)

                   :else
                   (:activeThemeIds library))}))))
        (get-in snapshot [:manifest :dependencies])))

(defn- unused-token-set-name
  [tokens-lib]
  (loop [candidate "Library Tokens"
         suffix 2]
    (if (ctob/get-set-by-name tokens-lib candidate)
      (recur (str "Library Tokens " suffix) (inc suffix))
      candidate)))

(defn add-dtcg-token-set
  [snapshot tokens-lib definitions]
  (if (or (empty? definitions)
          (not (string? (get-in snapshot [:runtime :dtcgTokenSet]))))
    tokens-lib
    (let [set-name  (unused-token-set-name tokens-lib)
          token-set (ctob/make-token-set
                     {:id (-> snapshot :runtime :dtcgTokenSet uuid/parse)
                      :name set-name
                      :tokens
                      (into (d/ordered-map)
                            (map (fn [{:keys [description id name type value]}]
                                   [name
                                    (ctob/make-token
                                     {:description description
                                      :id (runtime-id snapshot :tokens id)
                                      :name name
                                      :type (keyword type)
                                      :value (penpot-token-value type value)})]))
                            definitions)})]
      (-> tokens-lib
          (ctob/add-set token-set)
          (ctob/update-theme uuid/zero #(update % :sets conj set-name))
          (spts/set-active-themes
           (conj (spts/get-active-theme-paths tokens-lib)
                 ctob/hidden-theme-path))))))

(defn default-token-library
  []
  (let [token-set (ctob/make-token-set :name "Theme/Default")
        token-theme (ctob/make-token-theme
                     :group "Theme"
                     :name "Default"
                     :sets #{"Theme/Default"})]
    (-> (ctob/make-tokens-lib)
        (ctob/add-set token-set)
        (ctob/add-theme token-theme)
        (spts/activate-theme (ctob/get-id token-theme)))))
