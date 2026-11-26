;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.smallpen.projection.styles
  (:require
   [app.common.data :as d]
   [app.common.fonts :as cfnt]
   [app.common.types.color :as color]
   [app.common.uuid :as uuid]
   [app.main.smallpen.projection.common :refer [lookup
                                                referenced-asset
                                                runtime-id]]
   [cuerdas.core :as str]))

(declare css-color->attrs)

(defn project-paint-color
  [color opacity]
  (let [parsed (or (css-color->attrs color)
                   (throw (ex-info "Unsupported SmallPen paint color"
                                   {:type :validation :code :unsupported-smallpen-paint-color
                                    :color color})))]
    {:color (:color parsed)
     :opacity (* (or opacity 1) (:opacity parsed))}))

(defn project-gradient
  [{:keys [endX endY gradientWidth startX startY stops type]}]
  {:type (case type
           "linear-gradient" :linear
           "radial-gradient" :radial
           (throw (ex-info "unsupported SmallPen gradient type"
                           {:type :validation
                            :code :unsupported-smallpen-gradient-type
                            :gradient-type type})))
   :start-x startX
   :start-y startY
   :end-x endX
   :end-y endY
   :width gradientWidth
   :stops (mapv (fn [{:keys [color offset opacity]}]
                  (let [paint (project-paint-color color opacity)]
                    (cond-> {:color (:color paint) :offset offset}
                      (or (number? opacity) (not= 1 (:opacity paint)))
                      (assoc :opacity (:opacity paint)))))
                stops)})

(defn- media-asset
  [snapshot media-id]
  (let [entry (first (get-in snapshot [:manifest :entries :assets]))
        media (some->> entry
                       (lookup (:entries snapshot))
                       (:media)
                       (some #(when (= media-id (:id %)) %)))]
    (or media
        (throw (ex-info "missing SmallPen Media asset"
                        {:type :validation
                         :code :missing-smallpen-media
                         :media-id media-id})))))

(defn project-media-reference
  [snapshot media-reference]
  (let [{:keys [asset-id owner]} (referenced-asset snapshot media-reference)
        {:keys [height mimeType name width]} (media-asset owner asset-id)]
    {:id (runtime-id owner :media asset-id)
     :height height
     :keep-aspect-ratio true
     :mtype mimeType
     :name name
     :width width}))

(defn project-fills
  [snapshot values]
  (mapv (fn [{:keys [color colorRef opacity type] :as fill}]
          (when-not (contains? #{"image" "linear-gradient" "radial-gradient" "solid"}
                               type)
            (throw (ex-info "unsupported SmallPen fill type"
                            {:type :validation
                             :code :unsupported-smallpen-fill-type
                             :fill-type type})))
          (cond-> {:fill-opacity (or opacity 1)}
            (= type "solid")
            (merge (let [paint (project-paint-color color opacity)]
                     {:fill-color (:color paint) :fill-opacity (:opacity paint)}))

            (= type "image")
            (assoc :fill-image (project-media-reference snapshot
                                                        (:mediaRef fill)))

            (or (= type "linear-gradient")
                (= type "radial-gradient"))
            (assoc :fill-color-gradient (project-gradient fill))

            (some? colorRef)
            (merge (let [{:keys [asset-id file-id owner]}
                         (referenced-asset snapshot colorRef)]
                     {:fill-color-ref-file file-id
                      :fill-color-ref-id (runtime-id owner :colors asset-id)}))))
        values))

(defn project-strokes
  [snapshot values]
  (mapv (fn [{:keys [alignment capEnd capStart color dash gap hidden opacity
                     colorRef style type width widthTop widthRight widthBottom
                     widthLeft] :as stroke}]
          (when-not (contains? #{"image" "linear-gradient" "radial-gradient" "solid"}
                               type)
            (throw (ex-info "unsupported SmallPen stroke type"
                            {:type :validation
                             :code :unsupported-smallpen-stroke-type
                             :stroke-type type})))
          (cond-> {:stroke-alignment (keyword (or alignment "inner"))
                   :stroke-opacity (or opacity 1)
                   :stroke-style (keyword (or style "solid"))
                   :stroke-width (or width 1)}
            ;; Per-side widths; a missing side uses the stroke width.
            (some some? [widthTop widthRight widthBottom widthLeft])
            (assoc :stroke-width-top (or widthTop width 1)
                   :stroke-width-right (or widthRight width 1)
                   :stroke-width-bottom (or widthBottom width 1)
                   :stroke-width-left (or widthLeft width 1))

            (= type "solid")
            (merge (let [paint (project-paint-color color opacity)]
                     {:stroke-color (:color paint) :stroke-opacity (:opacity paint)}))

            (= type "image")
            (assoc :stroke-image (project-media-reference snapshot
                                                          (:mediaRef stroke)))

            (or (= type "linear-gradient")
                (= type "radial-gradient"))
            (assoc :stroke-color-gradient (project-gradient stroke))

            (some? capStart) (assoc :stroke-cap-start (keyword capStart))
            (some? capEnd) (assoc :stroke-cap-end (keyword capEnd))
            (number? dash) (assoc :stroke-dash dash)
            (number? gap) (assoc :stroke-gap gap)
            (some? hidden) (assoc :hidden hidden)
            (some? colorRef)
            (merge (let [{:keys [asset-id file-id owner]}
                         (referenced-asset snapshot colorRef)]
                     {:stroke-color-ref-file file-id
                      :stroke-color-ref-id (runtime-id owner :colors asset-id)}))))
        values))

(def ^:private default-text-style
  {:fontFamily "sourcesanspro"
   :fontId "sourcesanspro"
   :fontSize 14
   :fontStyle "normal"
   :fontVariantId "regular"
   :fontWeight 400
   :letterSpacing 0
   :lineHeight 1.2
   :textAlign "left"
   :textDecoration "none"
   :textDirection "ltr"
   :textTransform "none"
   :verticalAlign "top"})

(def ^:private built-in-font-family-ids
  #{"sourcesanspro"})

(defn- font-identity
  [value]
  (some-> value
          (str/lower)
          (str/replace #"[^a-z0-9]" "")))

(defn- embedded-fonts
  [snapshot]
  (->> (get-in snapshot [:manifest :entries :assets])
       (mapcat #(get (lookup (:entries snapshot) %) :fonts))))

(defn project-font-id
  [snapshot font-id font-family]
  (let [family-id (font-identity font-family)
        fonts (get-in snapshot [:runtime :fonts])
        embedded-id (or (lookup fonts font-id)
                        (some (fn [font]
                                (when (= family-id (font-identity (:family font)))
                                  (lookup fonts (:id font))))
                              (embedded-fonts snapshot)))]
    (cond
      (contains? built-in-font-family-ids family-id)
      family-id

      embedded-id
      (str "custom-" embedded-id)

      :else
      font-id)))

(def ^:private source-sans-pro-variants
  {[200 "normal"] "200"
   [200 "italic"] "200italic"
   [300 "normal"] "300"
   [300 "italic"] "300italic"
   [400 "normal"] "regular"
   [400 "italic"] "italic"
   [600 "normal"] "600"
   [600 "italic"] "600italic"
   [700 "normal"] "bold"
   [700 "italic"] "bolditalic"
   [900 "normal"] "black"
   [900 "italic"] "blackitalic"})

(defn project-font-variant-id
  [snapshot font-id font-variant-id font-weight font-style]
  (cond
    (= font-id "sourcesanspro")
    (get source-sans-pro-variants
         [font-weight font-style]
         font-variant-id)

    (and (string? font-id) (str/starts-with? font-id "custom-"))
    (let [font (->> (embedded-fonts snapshot)
                    (d/seek #(= font-id (project-font-id snapshot (:id %) (:family %)))))
          variants (:variants font)
          matching-style (filter #(= font-style (:style %)) variants)
          variant (cfnt/closest-variant (if (seq matching-style) matching-style variants)
                                        font-weight font-style)]
      ;; Native custom font IDs use style-weight, rather than package variant IDs.
      ;; Resolve after Token overrides for every rendering host.
      (if variant
        (str (:style variant) "-" (:weight variant))
        font-variant-id))

    :else font-variant-id))

(defn- project-text-span
  [snapshot text fills style]
  (let [{:keys [fontFamily fontId fontSize fontStyle fontVariantId fontWeight
                letterSpacing lineHeight textDecoration textTransform
                typographyRef]} style
        projected-font-id (project-font-id snapshot fontId fontFamily)]
    (cond-> {:fills fills
             :font-family fontFamily
             :font-id projected-font-id
             :font-size (str fontSize)
             :font-style fontStyle
             :font-variant-id (project-font-variant-id snapshot
                                                       projected-font-id
                                                       fontVariantId
                                                       fontWeight
                                                       fontStyle)
             :font-weight (str fontWeight)
             :letter-spacing (str letterSpacing)
             :line-height (str lineHeight)
             :text text
             :text-decoration textDecoration
             :text-transform textTransform}
      (some? typographyRef)
      (merge (let [{:keys [asset-id file-id owner]}
                   (referenced-asset snapshot typographyRef)]
               {:typography-ref-file file-id
                :typography-ref-id
                (runtime-id owner :typographies asset-id)})))))

(defn project-text-content
  [snapshot text fills text-style text-blocks]
  (let [base-style (merge default-text-style text-style)
        base-fills (if (seq fills)
                     (project-fills snapshot fills)
                     [{:fill-color "#000000" :fill-opacity 1}])
        blocks     (if (seq text-blocks)
                     text-blocks
                     (mapv (fn [line]
                             {:runs [{:text line}]})
                           (.split text "\n")))
        paragraphs (mapv
                    (fn [{:keys [runs textStyle]}]
                      (let [block-style (merge base-style textStyle)
                            {:keys [lineHeight textAlign textDirection]} block-style]
                        {:type "paragraph"
                         :line-height (str lineHeight)
                         :text-align textAlign
                         :text-direction textDirection
                         :children
                         (mapv (fn [{:keys [fills text textStyle]}]
                                 (project-text-span
                                  snapshot
                                  text
                                  (if (seq fills)
                                    (project-fills snapshot fills)
                                    base-fills)
                                  (merge block-style textStyle)))
                               runs)}))
                    blocks)]
    {:type "root"
     :vertical-align (:verticalAlign base-style)
     :children [{:type "paragraph-set"
                 :children paragraphs}]}))

(defn- invalid-shadow
  [value]
  (throw (ex-info "unsupported SmallPen shadow"
                  {:type :validation
                   :code :unsupported-smallpen-shadow
                   :shadow value})))

(defn- shadow-length
  "A shadow length is a number or a px string (\"4\", \"4px\")."
  [record value]
  (cond
    (nil? value) 0
    (number? value) value

    (and (string? value) (re-matches #"-?\d+(\.\d+)?(px)?" (str/trim value)))
    (js/parseFloat value)

    :else (invalid-shadow record)))

(defn- dtcg-shadow
  "A DTCG shadow object -> a native shadow record carrying the full common
  Shadow schema (id, style, hidden, color attrs), so effects panel edits
  re-validated with check-shadow succeed and rgba/hex colors keep their
  alpha. Older Packages store the offsets as x/y."
  [value]
  (let [field #(some (fn [key] (lookup value key)) %)
        color (css-color->attrs (field ["color"]))]
    (when-not color
      (throw (ex-info "unsupported SmallPen shadow color"
                      {:type :validation
                       :code :unsupported-smallpen-shadow-color
                       :color (field ["color"])})))
    {:id nil
     :style (if (or (true? (field ["inset"]))
                    (= "inner-shadow" (field ["style"]))) :inner-shadow :drop-shadow)
     :hidden (true? (field ["hidden"]))
     :blur (shadow-length value (field ["blur"]))
     :offset-x (shadow-length value (field ["offsetX" "offset-x" "x"]))
     :offset-y (shadow-length value (field ["offsetY" "offset-y" "y"]))
     :spread (shadow-length value (field ["spread"]))
     :color color}))

(defn- native-shadow
  "A shadow edited in Penpot is stored as its native record, with the
  style as a string, the id as a uuid string and color attrs as a map."
  [value]
  (let [style (keyword (or (lookup value "style") "drop-shadow"))
        color (lookup value "color")]
    (when-not (and (contains? #{:drop-shadow :inner-shadow} style)
                   (map? color))
      (invalid-shadow value))
    {:id (some-> (lookup value "id") str uuid/parse*)
     :style style
     :hidden (true? (lookup value "hidden"))
     :blur (shadow-length value (lookup value "blur"))
     :offset-x (shadow-length value (lookup value "offset-x"))
     :offset-y (shadow-length value (lookup value "offset-y"))
     :spread (shadow-length value (lookup value "spread"))
     :color (cond-> {:color (lookup color "color")
                     :opacity (or (lookup color "opacity") 1)}
              (some? (lookup color "ref-id"))
              (assoc :ref-id (uuid/parse* (str (lookup color "ref-id"))))

              (some? (lookup color "ref-file"))
              (assoc :ref-file (uuid/parse* (str (lookup color "ref-file")))))}))

(defn project-shadow
  "A Package shadow (one record or a list) -> Penpot's native shadow
  vector. Records are DTCG objects (what a bound shadow Token resolves to)
  or native records saved from Penpot; anything else fails explicitly
  rather than reaching the shape unconverted."
  [value]
  (let [records (if (map? value) [value] value)]
    (when-not (and (sequential? records) (every? map? records))
      (invalid-shadow value))
    (mapv (fn [record]
            (if (map? (lookup record "color"))
              (native-shadow record)
              (dtcg-shadow record)))
          records)))

(defn- css-color->attrs
  "Parse a css color (hex or rgb()/rgba() string) into the native shadow
  color attrs {:color hex :opacity}, or nil when unparsable."
  [value]
  (let [s    (some-> value str str/trim)
        rgba (re-matches #"rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)\s*(?:,\s*([0-9.]+)\s*)?\)"
                         (or s ""))
        hex2 (fn [n]
               (let [h (.toString (js/Math.round (js/Math.min 255 (js/Math.max 0 n))) 16)]
                 (if (< (count h) 2) (str "0" h) h)))]
    (cond
      (= "transparent" s)
      {:color "#000000" :opacity 0}

      rgba
      {:color (str "#" (hex2 (js/parseFloat (nth rgba 1)))
                   (hex2 (js/parseFloat (nth rgba 2)))
                   (hex2 (js/parseFloat (nth rgba 3))))
       :opacity (or (some-> (nth rgba 4) js/parseFloat) 1)}

      (and (string? s) (str/starts-with? s "#"))
      (let [hex (subs s 1)]
        (case (count hex)
          3 {:color (str "#" (apply str (mapcat #(repeat 2 %) hex))) :opacity 1}
          4 {:color (str "#" (apply str (mapcat #(repeat 2 %) (subs hex 0 3))))
             :opacity (/ (js/parseInt (apply str (repeat 2 (subs hex 3 4))) 16) 255)}
          6 {:color s :opacity 1}
          8 {:color (str "#" (subs hex 0 6))
             :opacity (/ (js/parseInt (subs hex 6 8) 16) 255)}
          nil))

      (color/parse s)
      {:color (color/parse s) :opacity (if (= "transparent" s) 0 1)})))

(defn board-text-metrics
  [text size]
  (let [lines (str/split (str text) "\n")]
    {:width (max 80 (* size (apply max 0 (map (fn [line]
                                                (reduce + 0 (map #(if (> (.charCodeAt % 0) 255) 1 0.62) line)))
                                              lines))))
     :height (max 18 (* 1.4 size (max 1 (count lines))))}))
