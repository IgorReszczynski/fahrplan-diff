from conftest import CONTRACTS, ORDER


def test_every_contract_file_is_loaded(con):
    assert sorted(ORDER) == sorted(path.stem for path in CONTRACTS.glob("*.sql"))
    assert con.execute("SELECT count(*) FROM duckdb_tables()").fetchone()[0] > len(ORDER)
