;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.edit-policy
  (:require
   [app.util.i18n :refer [tr]]))

(defn generated-page?
  "The native Components page is rebuilt from the Package on every load; it
  is not a Package page to rename, move or delete."
  [page]
  (true? (get-in page [:plugin-data :smallpen "components-page"])))

(defn- smallpen-file?
  "Only SmallPen projections carry file-level SmallPen plugin data, so every
  other file skips the per-change page lookup."
  [file]
  (some? (get-in file [:data :plugin-data :smallpen])))

(defn- change-page
  [pages change]
  (get pages (or (:page-id change)
                 (when (#{:mod-page :del-page :mov-page} (:type change)) (:id change))
                 (:main-instance-page change))))

(def ^:private derived-attributes
  #{:position-data :selrect :points :transform :transform-inverse})

(defn- bookkeeping?
  [change]
  (or (= :reg-objects (:type change))
      (and (= :mod-obj (:type change))
           (every? #(contains? derived-attributes (:attr %)) (:operations change)))))

(defn- blocked-decoration-change
  "The labels of the Components page are generated: only renderer
  bookkeeping may touch them, never a user edit."
  [pages change]
  (let [page (change-page pages change)]
    (when (and (generated-page? page)
               (not (bookkeeping? change))
               (some #(= "decoration"
                         (get-in page [:objects % :plugin-data :smallpen "components-page"]))
                     (into [(:id change) (:parent-id change)] (:shapes change))))
      :decoration)))

(defn- blocked-change
  [pages change]
  (if (and (#{:mod-page :del-page :mov-page} (:type change))
           (generated-page? (change-page pages change)))
    :generated-page
    (blocked-decoration-change pages change)))

(defn commit-block-reason
  "Gate BEFORE the local commit, undo stack and persistence buffer. Reject
  the complete user action, never silently save half of a blocked edit."
  ([file changes]
   (commit-block-reason file changes nil))
  ([file changes _origin]
   (when (smallpen-file? file)
     (let [pages (get-in file [:data :pages-index])]
       ;; Preserve renderer measurement commits: they update local text geometry
       ;; and are already accepted as canonical no-ops by the adapter.
       (some #(blocked-change pages %) changes)))))

(defn- copied-shape?
  "Duplicate and paste mark each new shape's add-obj with the id it was
  copied from; an undo that restores a deleted shape does not."
  [change]
  (and (= :add-obj (:type change))
       (some? (:old-id change))
       (some? (get-in change [:obj :plugin-data :smallpen]))))

(def ^:private main-identity-keys
  "SmallPen plugin-data that only a component main carries."
  #{"component-id" "variant-id" "layout-offset"})

(defn- instantiated-copy?
  "Instantiating a component (an Assets drop, a variant switch) copies the
  main's shapes with their plugin-data, so the copy claims to be the main."
  [change]
  (let [obj (:obj change)]
    (and (= :add-obj (:type change))
         (not (:main-instance obj))
         (or (some? (:shape-ref obj))
             (some? (:component-id obj)))
         (some main-identity-keys
               (keys (get-in obj [:plugin-data :smallpen]))))))

(defn without-copied-identity
  "A copied or instantiated shape is a new Package node, but it carries the
  original's SmallPen plugin-data (node id, source refs, layout offset) until
  the next projection. Drop it so nothing resolves the copy to the original."
  [file changes]
  (let [copy? (some-fn copied-shape? instantiated-copy?)]
    (if (and (smallpen-file? file)
             (some copy? changes))
      (mapv (fn [change]
              (cond-> change
                (copy? change)
                (update-in [:obj :plugin-data] dissoc :smallpen)))
            changes)
      changes)))

(defn blocked-message
  [reason]
  (case reason
    :decoration (tr "smallpen.design-system.blocked-decoration")
    :generated-page (tr "smallpen.design-system.blocked-generated-page")
    (tr "smallpen.design-system.blocked-structure")))
