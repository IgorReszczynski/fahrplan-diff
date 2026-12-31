import datetime as dt
import re

import duckdb
import pytest
from conftest import CONTRACTS, FILE_HASH, insert

DOCUMENT_HASH = "b" * 64
SENTENCE = "Ich wohne in Testwil, bitte antworten an name@example.org"
SURNAME = "Muster"

DOCUMENT = {
    "file_hash": DOCUMENT_HASH,
    "canton": "TG",
    "timetable_year": 2027,
    "consultation_year": 2026,
    "url": "https://www.example.ch/files/Antworten%202027.pdf",
    "retrieved_on": dt.date(2026, 12, 31),
    "page_count": 20,
    "completeness": "all_requests",
    "delete_copy_by": dt.date(2027, 12, 31),
}
REQUEST = {
    "canton": "TG",
    "timetable_year": 2027,
    "request_no": "1",
    "number_origin": "printed",
    "file_hash": DOCUMENT_HASH,
    "source_page": 1,
    "submissions": 1,
}
PART = {"canton": "TG", "timetable_year": 2027, "request_no": "1", "part_no": 1}
LINE = {**PART, "line_ref": "80.907"}
LABEL = {
    **PART,
    "codebook_version": 1,
    "labelled_by": "human",
    "labeller_no": 1,
    "saw_other_label": False,
    "topic": "extra_trip",
    "decision": "later",
    "earliest_year": 2029,
    "reason_class": "cost",
    "pipeline_version": "0.0.0",
}

ROWS = {
    "answer_document": {**DOCUMENT, "file_hash": "c" * 64},
    "past_request": {**REQUEST, "request_no": "2", "sender_type": "municipality", "sender_page": 1},
    "request_part": {**PART, "part_no": 2},
    "request_line": {**LINE, "feed_id": "old", "line_uid": "bus", "match_method": "manual"},
    "outcome_label": {**LABEL, "decision": "noted", "earliest_year": None, "reason_class": "none_stated"},
}

DOCUMENT_ROW = ROWS["answer_document"]
REQUEST_ROW = {**REQUEST, "request_no": "2"}

REJECTED = {
    "timetable year copied into the consultation year": ("answer_document", DOCUMENT_ROW, {"consultation_year": 2027}),
    "consultation after the timetable year": ("answer_document", DOCUMENT_ROW, {"consultation_year": 2028}),
    "document that hides whether it is a selection": ("answer_document", DOCUMENT_ROW, {"completeness": None}),
    "document without pages": ("answer_document", DOCUMENT_ROW, {"page_count": 0}),
    "private copy without a deletion date": ("answer_document", DOCUMENT_ROW, {"delete_copy_by": None}),
    "copy due for deletion before it was fetched": (
        "answer_document",
        DOCUMENT_ROW,
        {"delete_copy_by": dt.date(2026, 12, 30)},
    ),
    "copy deleted before it was fetched": (
        "answer_document",
        DOCUMENT_ROW,
        {"copy_deleted_on": dt.date(2026, 12, 30)},
    ),
    "request filed under a year its document does not cover": ("past_request", REQUEST_ROW, {"timetable_year": 2026}),
    "request filed under a canton that did not answer it": ("past_request", REQUEST_ROW, {"canton": "SG"}),
    "request on page zero": ("past_request", REQUEST_ROW, {"source_page": 0}),
    "request that nobody sent": ("past_request", REQUEST_ROW, {"submissions": 0}),
    "request with an unknown number of senders": ("past_request", REQUEST_ROW, {"submissions": None}),
    "sender type without the page that states it": ("past_request", REQUEST_ROW, {"sender_type": "private_person"}),
    "sender type stated on page zero": ("past_request", ROWS["past_request"], {"sender_page": 0}),
    "part zero of a request": ("request_part", ROWS["request_part"], {"part_no": 0}),
    "line match without a method": ("request_line", ROWS["request_line"], {"match_method": None}),
    "line match without its feed": ("request_line", ROWS["request_line"], {"feed_id": None}),
    "match to a line that does not exist": ("request_line", ROWS["request_line"], {"line_uid": "missing"}),
    "label without its topic": ("outcome_label", LABEL, {"topic": None}),
    "missing decision instead of unclear": ("outcome_label", LABEL, {"decision": None}),
    "missing reason instead of unclear": ("outcome_label", LABEL, {"reason_class": None}),
    "label that hides whether it was blind": ("outcome_label", LABEL, {"saw_other_label": None}),
    "label without a codebook": ("outcome_label", LABEL, {"codebook_version": 0}),
    "label by nobody": ("outcome_label", LABEL, {"labeller_no": 0}),
    "rejection that carries a later year": ("outcome_label", LABEL, {"decision": "rejected"}),
    "later year that is not later": ("outcome_label", LABEL, {"earliest_year": 2027}),
    "postponement whose reason is marked as not needed": ("outcome_label", LABEL, {"reason_class": "not_applicable"}),
    "accepted request with a reason for refusal": (
        "outcome_label",
        {**LABEL, "decision": "accepted", "earliest_year": None, "reason_class": "not_applicable"},
        {"reason_class": "cost"},
    ),
}


@pytest.fixture(autouse=True)
def answers(con):
    insert(con, "answer_document", DOCUMENT)
    insert(con, "past_request", REQUEST)
    insert(con, "request_part", PART)


@pytest.mark.parametrize("case", REJECTED)
def test_rejects_the_false_row(rejects, case):
    rejects(*REJECTED[case])


@pytest.mark.parametrize("text", [SENTENCE, SURNAME])
def test_no_text_column_takes_words_from_a_resident(con, text):
    contract = (CONTRACTS / "outcomes.sql").read_text(encoding="utf-8")
    assert set(re.findall(r"CREATE TABLE (\w+)", contract)) == set(ROWS)
    accepted = []
    for table, row in ROWS.items():
        query = "SELECT column_name FROM duckdb_columns() WHERE table_name = ? AND data_type = 'VARCHAR'"
        for (column,) in con.execute(query, [table]).fetchall():
            try:
                insert(con, table, {**row, column: text})
                accepted.append((table, column))
            except duckdb.ConstraintException:
                pass
    assert accepted == []
    for table, row in ROWS.items():
        insert(con, table, row)


def test_one_request_keeps_several_topics_with_their_own_answers(con):
    insert(con, "request_part", {**PART, "part_no": 2})
    insert(con, "outcome_label", LABEL)
    stop = {"part_no": 2, "topic": "stop", "decision": "rejected", "earliest_year": None, "reason_class": "unclear"}
    insert(con, "outcome_label", {**LABEL, **stop})
    rows = con.execute("SELECT topic, decision FROM outcome_label WHERE request_no = '1' ORDER BY part_no").fetchall()
    assert rows == [("extra_trip", "later"), ("stop", "rejected")]


def test_the_same_request_can_be_answered_by_two_cantons(con):
    other = {**DOCUMENT, "file_hash": "c" * 64, "canton": "ZH"}
    insert(con, "answer_document", other)
    insert(con, "past_request", {**REQUEST, "request_no": "2", "shared_request_id": "s1"})
    insert(con, "past_request", {**REQUEST, "canton": "ZH", "file_hash": other["file_hash"], "shared_request_id": "s1"})
    query = "SELECT count(*), count(DISTINCT canton) FROM past_request WHERE shared_request_id = 's1'"
    assert con.execute(query).fetchone() == (2, 2)


@pytest.mark.parametrize("line_ref", ["80.907", "80.N50", "840", "800.02", "IC8", "S14"])
def test_a_printed_line_reference_is_kept_without_a_match(con, line_ref):
    insert(con, "request_line", {**LINE, "line_ref": line_ref})
    assert con.execute("SELECT line_ref, line_uid FROM request_line").fetchall() == [(line_ref, None)]


def test_only_a_blind_second_human_label_counts_for_agreement(con):
    insert(con, "outcome_label", LABEL)
    insert(con, "outcome_label", {**LABEL, "labeller_no": 2, "saw_other_label": True})
    insert(con, "outcome_label", {**LABEL, "labelled_by": "model", "labeller_no": 4})
    assert con.execute("SELECT count(*) FROM independent_label_pair").fetchone() == (0,)
    insert(con, "outcome_label", {**LABEL, "labeller_no": 3, "reason_class": "low_benefit"})
    pairs = con.execute(
        "SELECT first_labeller, second_labeller, same_topic, same_decision, same_reason FROM independent_label_pair"
    ).fetchall()
    assert pairs == [(1, 3, True, True, False)]


def test_an_answer_document_in_the_raw_store_is_reported(con):
    query = "SELECT file_hash FROM answer_document_in_raw_store"
    assert con.execute(query).fetchall() == []
    insert(con, "answer_document", {**DOCUMENT, "file_hash": FILE_HASH})
    assert con.execute(query).fetchall() == [(FILE_HASH,)]
