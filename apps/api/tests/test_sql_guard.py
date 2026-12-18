"""The server-side SQL boundary.

Unlike `ai/validator.py` — which filters SQL the *browser* will run — this guard
decides what executes on our hardware with our storage credentials. Every case
below is a thing an attacker would actually try.
"""

import pytest

from app.compute.sql_guard import check, inject_limit

TABLES = ["orders", "customers"]


def allowed(sql: str) -> bool:
    return check(sql, TABLES).ok


# -- what should run ----------------------------------------------------------


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT * FROM orders",
        "SELECT count(*) FROM orders GROUP BY region",
        "SELECT o.id FROM orders o JOIN customers c ON o.cid = c.id",
        "WITH recent AS (SELECT * FROM orders) SELECT * FROM recent",
        "SELECT * FROM (SELECT * FROM orders) t",
        "SELECT * FROM orders UNION ALL SELECT * FROM customers",
        "SELECT * FROM range(10)",
        "SELECT * FROM orders ORDER BY id LIMIT 10",
    ],
)
def test_read_only_queries_are_allowed(sql):
    assert allowed(sql), check(sql, TABLES).error


# -- statement smuggling ------------------------------------------------------


def test_multiple_statements_are_rejected():
    # The classic bypass: a checker that only inspects the first statement.
    result = check("SELECT * FROM orders; DROP TABLE orders", TABLES)
    assert not result.ok
    assert "one SQL statement" in (result.error or "")


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO orders VALUES (1)",
        "UPDATE orders SET id = 2",
        "DELETE FROM orders",
        "CREATE TABLE evil AS SELECT 1",
        "DROP TABLE orders",
        "ALTER TABLE orders ADD COLUMN x INT",
    ],
)
def test_writes_are_rejected(sql):
    assert not allowed(sql)


# -- DuckDB escape hatches ----------------------------------------------------


@pytest.mark.parametrize(
    "sql",
    [
        "COPY orders TO '/tmp/exfil.csv'",
        "ATTACH '/etc/passwd' AS leak",
        "INSTALL httpfs",
        "LOAD httpfs",
        "PRAGMA database_list",
        "SET s3_access_key_id='stolen'",
        "CALL pragma_version()",
    ],
)
def test_duckdb_escape_hatches_are_rejected(sql):
    assert not allowed(sql)


# -- filesystem and cross-tenant reads ----------------------------------------


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT * FROM read_csv('/etc/passwd')",
        "SELECT * FROM read_csv_auto('/etc/passwd')",
        "SELECT * FROM read_parquet('s3://another-tenant/secrets.parquet')",
        "SELECT * FROM read_json_auto('/etc/hosts')",
        "SELECT * FROM glob('/**')",
        "SELECT * FROM parquet_scan('s3://x/y')",
    ],
)
def test_file_and_network_reads_are_rejected(sql):
    """These parse as a Table with an *empty* name.

    Matching on table names alone silently lets every one of them through —
    which is exactly the bug this test exists to prevent regressing.
    """
    assert not allowed(sql)


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT * FROM orders WHERE id IN (SELECT id FROM read_csv('/etc/passwd'))",
        "SELECT 1 UNION SELECT * FROM read_parquet('s3://x/y')",
        "WITH leak AS (SELECT * FROM read_csv('/etc/passwd')) SELECT * FROM leak",
        "SELECT * FROM orders UNION ALL SELECT * FROM glob('/etc/*')",
    ],
)
def test_nested_file_reads_are_rejected(sql):
    """A read-only root is not enough — the whole tree has to be checked."""
    assert not allowed(sql)


def test_unknown_tables_are_rejected():
    result = check("SELECT * FROM other_tenants_data", TABLES)
    assert not result.ok
    assert "Unknown or unavailable table" in (result.error or "")


def test_unparseable_sql_is_rejected():
    assert not allowed("SELECT FROM WHERE ((")


# -- LIMIT injection ----------------------------------------------------------


def test_limit_is_injected_when_absent():
    sql, added = inject_limit("SELECT * FROM orders", 1000)
    assert added
    # max_rows + 1, so the engine can tell "exactly full" from "truncated".
    assert sql.endswith("LIMIT 1001")


def test_a_smaller_existing_limit_is_left_alone():
    sql, added = inject_limit("SELECT * FROM orders LIMIT 5", 1000)
    assert not added
    assert "LIMIT 5" in sql


def test_a_larger_existing_limit_is_capped():
    sql, added = inject_limit("SELECT * FROM orders LIMIT 999999", 1000)
    assert added
    assert sql.endswith("LIMIT 1001")


# -- CTE scope (bug 12) ---------------------------------------------------------


@pytest.mark.parametrize(
    "sql",
    [
        # A CTE defined in a nested subquery does not exist for the outer query.
        'SELECT * FROM "/etc/passwd" WHERE EXISTS (WITH "/etc/passwd" AS (SELECT 1) SELECT 1)',
        "SELECT * FROM secret_file, (WITH secret_file AS (SELECT 1) SELECT * FROM secret_file) t",
        # A CTE can't see the CTEs defined after it.
        "WITH a AS (SELECT * FROM b), b AS (SELECT * FROM orders) SELECT * FROM a",
    ],
)
def test_cte_names_only_cover_their_own_scope(sql):
    assert not allowed(sql)


@pytest.mark.parametrize(
    "sql",
    [
        "WITH a AS (SELECT * FROM orders), b AS (SELECT * FROM a) SELECT * FROM b",
        "SELECT * FROM (WITH t AS (SELECT * FROM orders) SELECT * FROM t) x",
        "WITH t AS (SELECT * FROM orders) SELECT * FROM (SELECT * FROM t) x",
        "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) "
        "SELECT * FROM r",
        "WITH t AS (SELECT * FROM orders) SELECT * FROM t UNION ALL SELECT * FROM t",
    ],
)
def test_ctes_resolve_within_their_scope(sql):
    assert allowed(sql), check(sql, TABLES).error


def test_qualified_table_names_are_rejected():
    assert not allowed("SELECT * FROM main.orders")
    assert not allowed("SELECT * FROM other_db.main.orders")


# -- functions (bug 12) --------------------------------------------------------


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT current_setting('s3_secret_access_key')",
        "SELECT current_setting('s3_secret_access_key') FROM orders",
        "SELECT getenv('AWS_SECRET_ACCESS_KEY')",
        "SELECT which_secret('s3://bucket/key', 's3')",
        "SELECT * FROM orders WHERE id IN (SELECT * FROM query('SELECT 1'))",
        "SELECT read_text('/etc/passwd')",
        "SELECT * FROM orders WHERE lower(current_setting('home_directory')) = 'x'",
    ],
)
def test_functions_that_read_settings_or_files_are_rejected(sql):
    assert not allowed(sql)


@pytest.mark.parametrize(
    "sql",
    [
        "SELECT lower(region), round(amount, 2), date_trunc('month', day) FROM orders",
        "SELECT strftime(day, '%Y-%m'), date_part('year', day) FROM orders",
        "SELECT regexp_replace(name, 'a', 'b'), coalesce(name, '') FROM customers",
        "SELECT median(amount), quantile_cont(amount, 0.9), string_agg(region, ',') FROM orders",
        "SELECT list_transform([1, 2], x -> x + 1), list_sum([1, 2])",
        "SELECT row_number() OVER (PARTITION BY region ORDER BY id) FROM orders",
    ],
)
def test_ordinary_functions_are_allowed(sql):
    assert allowed(sql), check(sql, TABLES).error
