;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.token-authoring
  "Transport between native TokensLib records and the shared App/CLI planners."
  (:require
   ["smallpen-token-authoring" :as core]
   [app.common.types.tokens-lib :as ctob]
   [app.common.uuid :as uuid]))

(defn- token->js
  [token]
  (clj->js (-> (into {} token)
               (dissoc :modified-at)
               (update :id #(when % (str %)))
               (update :type name))))

(defn- sets->js
  [tokens-lib]
  (to-array
   (map (fn [token-set]
          #js {:id (str (ctob/get-id token-set))
               :name (ctob/get-name token-set)
               :tokens (to-array (map token->js
                                      (vals (ctob/get-tokens tokens-lib
                                                             (ctob/get-id token-set)))))})
        (ctob/get-sets tokens-lib))))

(defn- edit->clj
  [^js edit value]
  {:set-id (uuid/parse (.-setId edit))
   :created? (.-created edit)
   :token (-> (js->clj (.-token edit) :keywordize-keys true)
              (assoc :value value)
              (update :id uuid/parse)
              (update :type keyword)
              (ctob/make-token))})

(defn- package-value
  "The creation form returns text even for numeric CSS variables.
  Keep aliases and text tokens unchanged."
  [type value]
  (if (and (string? value)
           (contains? #{:border-radius :dimensions :font-size :letter-spacing
                        :number :opacity :rotation :sizing :spacing :stroke-width} type)
           (re-matches #"[+-]?(?:\d+\.?\d*|\.\d+)(?:px|deg|%)?" value))
    (cond
      (and (= :opacity type) (.endsWith value "%")) (/ (js/parseFloat value) 100)
      (.endsWith value "%") value
      (and (.endsWith value "deg") (not= type :rotation)) value
      (and (.endsWith value "px") (contains? #{:opacity :number :rotation} type)) value
      :else (js/parseFloat value))
    value))

(defn create-row
  [tokens-lib set-ids token]
  (let [token (update token :value #(package-value (:type token) %))]
    (mapv #(edit->clj % (:value token))
          (array-seq (core/createTokenRow (sets->js tokens-lib)
                                          (to-array (map str set-ids))
                                          (token->js token)
                                          #(str (uuid/next)))))))

(defn write-cell
  [tokens-lib set-id template value]
  (let [value (package-value (:type template) value)]
    (edit->clj (core/writeTokenCell (sets->js tokens-lib)
                                    (str set-id)
                                    (token->js template)
                                    (clj->js value)
                                    #(str (uuid/next)))
               value)))
