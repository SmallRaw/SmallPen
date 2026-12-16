;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.ui.layers
  "Page-list helpers for SmallPen generated pages."
  (:require
   [app.main.smallpen :as smallpen]))

(defn skip-page-rename?
  "SmallPen refuses renames of generated pages, so a blur without an edit
  must not commit one. Penpot always commits the rename."
  [old-name new-name]
  (and (smallpen/enabled?)
       (= old-name new-name)))
