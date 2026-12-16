;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.tokens
  (:require
   [app.common.data :as d]
   [app.common.types.tokens-lib :as ctob]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [lookup runtime-id]]
   [app.main.smallpen.token-state :as spts]))

(defn token-library
  [snapshot]
  (->> (get-in snapshot [:manifest :entries :tokens])
       (map #(lookup (:entries snapshot) %))
       (some #(when (and (vector? (:sets %))
                         (vector? (:themes %)))
                %))))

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

(defn project-token-library
  [snapshot library]
  (let [token-sets
        (mapv (fn [{:keys [description id name tokens]}]
                (ctob/make-token-set
                 {:description description
                  :id (runtime-id snapshot :tokenSets id)
                  :name name
                  :tokens
                  ;; Canonical token order survives: a plain map literal
                  ;; would reorder sets with more than eight tokens.
                  (into (d/ordered-map)
                        (map (fn [{:keys [description id name type value]}]
                               [name
                                (ctob/make-token
                                 {:description description
                                  :id (runtime-id snapshot :tokens id)
                                  :name name
                                  :type (keyword type)
                                  :value (penpot-token-value type value)})]))
                        tokens)}))
              (:sets library))
        set-names (into {} (map (juxt :id :name)) (:sets library))
        themes
        (mapv (fn [{:keys [description externalId group id isSource name setIds]}]
                [id
                 (ctob/make-token-theme
                  {:description description
                   :external-id externalId
                   :group group
                   :id (runtime-id snapshot :tokenThemes id)
                   :is-source isSource
                   :name name
                   :sets (set (map #(lookup set-names %) setIds))})])
              (:themes library))
        by-id (into {} themes)
        active-theme-paths
        (into #{}
              (keep #(some-> (lookup by-id %) ctob/get-theme-path))
              (:activeThemeIds library))
        active-set-names
        (into #{}
              (keep #(lookup set-names %))
              (:activeSetIds library))
        result (reduce ctob/add-set (ctob/make-tokens-lib) token-sets)
        result (ctob/update-theme
                result
                uuid/zero
                (fn [_]
                  (ctob/make-hidden-theme :sets active-set-names)))
        result (reduce ctob/add-theme result (mapv second themes))]
    (spts/set-active-themes result
                            (cond-> active-theme-paths
                              (empty? active-theme-paths)
                              (conj ctob/hidden-theme-path)))))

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
