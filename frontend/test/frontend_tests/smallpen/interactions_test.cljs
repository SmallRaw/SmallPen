;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns frontend-tests.smallpen.interactions-test
  (:require
   [app.common.test-helpers.compositions :as ctho]
   [app.common.test-helpers.files :as cthf]
   [app.common.test-helpers.ids-map :as cthi]
   [app.common.test-helpers.shapes :as cths]
   [app.common.types.shape.interactions :as ctsi]
   [app.main.data.workspace.interactions :as dwi]
   [app.main.smallpen.preview :as preview]
   [app.main.smallpen.ui.outcomes :as outcomes]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.state :as ths]))

(t/use-fixtures :each
  {:before cthi/reset-idmap!})

(defn- make-smallpen-file
  "A SmallPen projected file (file-level SmallPen plugin data) with two
  boards on an ordinary source page."
  []
  (-> (cthf/sample-file :file1)
      (ctho/add-frame :board1 :name "Board 1")
      (ctho/add-frame :board2 :name "Board 2")
      (assoc :backend :smallpen)
      (assoc-in [:data :plugin-data :smallpen] {"package-id" "test"})))

(t/deftest smallpen-navigation-creates-a-persisted-flow
  (t/async
    done
    (let [file        (make-smallpen-file)
          board1-id   (:id (cths/get-shape file :board1))
          board2-id   (:id (cths/get-shape file :board2))
          page-id     (cthf/current-page-id file)
          interaction (-> ctsi/default-interaction
                          (ctsi/set-destination board2-id)
                          (assoc :position-relative-to board1-id))
          store       (ths/setup-store file)
          events      [(dwi/add-interaction page-id board1-id interaction)]]
      (ths/run-store
       store done events
       (fn [new-state]
         (let [data  (get-in new-state [:files (:current-file-id new-state) :data])
               shape (get-in data [:pages-index page-id :objects board1-id])
               flows (vals (get-in data [:pages-index page-id :flows]))]
           (t/is (= board2-id (get-in shape [:interactions 0 :destination]))
                 "the edit-policy gate lets source-page edits through")
           (t/is (= 1 (count flows))
                 "SmallPen keeps the Flow preview entry")
           (t/is (= board1-id (:starting-frame (first flows))))))))))

(t/deftest preview-route-receipts
  (let [start    (preview/arrive {} :a)
        pending  (assoc start :pending {:to :b :edge [:submit :b "Success"]})
        arrived  (preview/arrive pending :b)
        previous (preview/arrive (assoc arrived :pending {:to :a :cursor 0}) :a)]
    (t/is (empty? (:visited (preview/arrive pending :c))) "A fallback is not a played edge")
    (t/is (= #{[:submit :b "Success"]} (:visited arrived)))
    (t/is (= [:a :b] (:history previous)))
    (t/is (= 0 (:cursor previous)))
    (t/is (= [:a :c] (:history (preview/arrive previous :c))))
    (t/is (= (:visited arrived) (:visited (preview/arrive previous :c))))
    (t/is (= [] (vec (:visited (preview/arrive (assoc previous :pending {:to :a :reset true}) :a)))))))

(t/deftest preview-layout-loops-and-joins
  (let [ids    [:a :b :c :d :unreachable]
        graph  {:by-id (zipmap ids ids)
                :boards (mapv #(hash-map :id %) ids)
                :outgoing {:a [{:to :b} {:to :c} {:to :missing}]
                           :b [{:to :d}]
                           :c [{:to :d}]
                           :d [{:to :a}]}}
        result (preview/layout graph :a)]
    (t/is (= (set ids) (set (keys result))))
    (t/is (= (count ids) (count (set (vals result)))))
    (t/is (= (first (:b result)) (first (:c result))))
    (t/is (< (first (:a result)) (first (:b result)) (first (:d result))))))

(t/deftest branch-port-adds-unique-outcomes
  (let [base      {:event-type :click :action-type :navigate :destination :home}
        first-lbl (outcomes/next-label base "Error" "Default")
        with-one  (outcomes/add-branch base :error first-lbl)
        dup-lbl   (outcomes/next-label with-one "Error" "Default")
        with-two  (outcomes/add-branch with-one :error-2 dup-lbl)
        blank-lbl (outcomes/next-label with-two "   " "Default")]
    (t/is (nil? (:result with-one))
          "adding a second branch keeps slot 0 as the unnamed default")
    (t/is (= "Error" first-lbl))
    (t/is (= [{:label "Error" :destination :error}] (:outcomes with-one)))
    (t/is (= "Error 2" dup-lbl))
    (t/is (= [{:label "Error" :destination :error}
              {:label "Error 2" :destination :error-2}]
             (:outcomes with-two)))
    (t/is (= "Default 2" blank-lbl)
          "blank target names fall back to the default label without colliding with slot 0")
    (t/is (= :retry (get-in (outcomes/retarget with-two 1 :retry) [:outcomes 0 :destination])))
    (t/is (= [1 base]
             (outcomes/find-click-navigate
              [{:event-type :mouse-enter :action-type :open-overlay :destination :tip}
               base])))))
