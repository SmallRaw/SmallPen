;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.ui.colorpicker
  "SmallPen color token reference state hook for Penpot's colorpicker."
  (:require
   [app.common.types.color :as cc]
   [app.main.data.tinycolor :as tinycolor]
   [app.main.smallpen :as smallpen]
   [rumext.v2 :as mf]))

(defn use-reference-state
  [{:keys [applied-token on-token-change on-token-detach on-reference-accept update-picker-color]}]
  (let [reference-name*    (mf/use-state applied-token)
        reference-name     (deref reference-name*)
        reference-name-ref (mf/use-ref applied-token)

        set-reference-name
        (mf/use-fn
         (fn [token-name]
           (mf/set-ref-val! reference-name-ref token-name)
           (reset! reference-name* token-name)))

        clear-reference
        (mf/use-fn
         (mf/deps on-token-detach)
         (fn []
           (when-let [token-name (and (smallpen/enabled?)
                                      (mf/ref-val reference-name-ref))]
             (set-reference-name nil)
             (when (fn? on-token-detach)
               (on-token-detach token-name)))))

        handle-change-reference
        (mf/use-fn
         (mf/deps on-token-change update-picker-color)
         (fn [event token]
           (set-reference-name (:name token))
           (if (fn? on-token-change)
             (on-token-change event token)
             (when-let [color (tinycolor/valid-color (:resolved-value token))]
               (let [hex     (tinycolor/->hex-string color)
                     alpha   (tinycolor/alpha color)
                     [r g b] (cc/hex->rgb hex)
                     [h s v] (cc/hex->hsv hex)]
                 (update-picker-color {:hex hex
                                       :alpha alpha
                                       :r r :g g :b b
                                       :h h :s s :v v}))))))

        accept-reference
        (mf/use-fn
         (mf/deps on-reference-accept)
         (fn []
           (when (and (mf/ref-val reference-name-ref)
                      (fn? on-reference-accept))
             (on-reference-accept (str "{" (mf/ref-val reference-name-ref) "}"))
             true)))]

    (mf/with-effect [applied-token]
      (set-reference-name applied-token))

    {:reference-name reference-name
     :clear-reference clear-reference
     :handle-change-reference handle-change-reference
     :accept-reference accept-reference}))
