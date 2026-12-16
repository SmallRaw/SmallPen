;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.smallpen.ui.tokens.matrix-popover)

(def popover-viewport-gap 8)

(defn popup-position
  [node]
  (let [rect (.getBoundingClientRect node)
        width (max 192 (.-width rect))
        max-left (max popover-viewport-gap
                      (- (.-innerWidth js/window) width popover-viewport-gap))]
    {:left (-> (.-left rect)
               (max popover-viewport-gap)
               (min max-left))
     :top (+ (.-bottom rect) 4)
     :width width}))
