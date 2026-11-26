;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.ui.assets
  "SmallPen adjustments to the workspace assets sidebar."
  (:require
   [app.main.data.style-dictionary :as sd]
   [app.main.smallpen :as smallpen]
   [app.main.smallpen.token-state :as spts]
   [app.main.ui.workspace.sidebar.assets.common :as cmm]
   [app.main.smallpen.ui.assets.media :refer [media-section*]]
   [app.main.smallpen.ui.assets.tokens :refer [tokens-section*]]
   [app.main.smallpen.ui.assets.tokens-data :as tokens-data]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(defn section-filter-options
  "SmallPen packages hold graphics instead of library colors, so the
  assets filter offers Graphics where Penpot offers Colors."
  [options]
  (mapv (fn [{:keys [id handler] :as option}]
          (if (= "colors" id)
            {:name    (tr "workspace.assets.graphics")
             :id      "graphics"
             :handler handler}
            option))
        options))

(defn use-library-extras
  "Hook with the assets a SmallPen library card lists besides Penpot's:
  filtered media, and the active Tokens of linked (non-local) libraries.
  Both stay empty outside SmallPen."
  [library filters is-local]
  (let [smallpen?    (smallpen/enabled?)
        media        (:media library)
        tokens-lib   (:tokens-lib library)
        show-tokens? (and smallpen? (not is-local))

        active-tokens
        (mf/with-memo [tokens-lib show-tokens?]
          (if (and show-tokens? tokens-lib)
            (spts/get-tokens-in-active-sets tokens-lib)
            {}))

        resolved-tokens
        (sd/use-resolved-tokens* active-tokens)

        filtered-media
        (mf/with-memo [filters media smallpen?]
          (if smallpen?
            (cmm/apply-filters (vals media) filters)
            []))

        token-groups
        (mf/with-memo [active-tokens resolved-tokens filters]
          (tokens-data/library-token-groups active-tokens
                                            resolved-tokens
                                            filters))]
    {:media filtered-media
     :token-groups token-groups}))

(defn library-visibility
  "Visibility flags for SmallPen-managed asset sections inside a file library."
  [{:keys [is-local filters-section has-filters-term? media token-groups]}]
  (let [smallpen?   (smallpen/enabled?)
        token-count (reduce + 0 (map (comp count :tokens) token-groups))]
    {:smallpen?        smallpen?
     :show-media?      (and smallpen?
                            (or (= filters-section "all")
                                (= filters-section "graphics"))
                            (pos? (count media)))
     :show-tokens?     (and smallpen?
                            (not is-local)
                            (= filters-section "all")
                            (or (pos? token-count)
                                (not has-filters-term?)))
     :force-open-tokens? (when ^boolean has-filters-term? (> 60 token-count))}))

(mf/defc media-section-slot*
  [{:keys [show? file-id media has-filters-term? open-status]}]
  (when ^boolean show?
    [:> media-section*
     {:file-id file-id
      :media media
      :is-open (or ^boolean has-filters-term?
                   ^boolean (get open-status :graphics false))}]))

(mf/defc tokens-section-slot*
  [{:keys [show? file-id token-groups force-open? open-status]}]
  (when ^boolean show?
    [:> tokens-section*
     {:file-id file-id
      :token-groups token-groups
      :is-open (or ^boolean force-open?
                   ^boolean (get open-status :tokens true))}]))
