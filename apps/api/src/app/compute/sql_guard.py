"""Statement classification for **server-side** query execution.

This is not the same job as `ai/validator.py`. That module filters generated SQL
that the browser will run on the user's own machine, so a miss costs quality.
Here the SQL runs on our hardware against other tenants' storage credentials, so
a miss is a breach. The rules are correspondingly paranoid:

- exactly one statement, and it must be a read-only SELECT-family root;
- no DuckDB escape hatches — `ATTACH`, `COPY ... TO`, `INSTALL`/`LOAD`,
  `PRAGMA`/`SET`, `EXPORT`, `CALL`;
- no filesystem or network reachable from a table function: every source must
  be one of the dataset names we bound into the session, so `read_csv('/etc/…')`,
  `read_parquet('s3://someone-elses-bucket/…')` and `url` reads all fail;
- a CTE name only covers table references *in its scope*, so a nested
  `WITH "/etc/passwd" AS (…)` can't make an outer `FROM "/etc/passwd"` look
  like a CTE;
- function calls are allowlisted: anything sqlglot doesn't model as a known
  SQL function must be on `_SAFE_ANONYMOUS_FUNCTIONS`, which keeps out
  `current_setting`, `getenv`, `which_secret`, `query` and friends.

Defense in depth: `engine.py` additionally runs DuckDB with
`enable_external_access` off, allowing only the files it binds, and holds the
S3 keys in a secret rather than readable settings, so a parser bypass still
hits a closed door.
"""

from __future__ import annotations

from dataclasses import dataclass

import sqlglot
from sqlglot import exp

_READ_ONLY_ROOTS = (exp.Select, exp.Union, exp.Intersect, exp.Except)

# Table functions that reach outside the bound datasets. Anything not in the
# allowlist below is rejected by name, so this list is belt-and-braces for
# clearer error messages on the obvious attempts.
_FILE_FUNCTIONS = {
    "read_csv",
    "read_csv_auto",
    "read_parquet",
    "read_json",
    "read_json_auto",
    "read_ndjson",
    "read_text",
    "read_blob",
    "parquet_scan",
    "csv_scan",
    "glob",
    "sniff_csv",
    "delta_scan",
    "iceberg_scan",
}

# Set-returning functions that are pure computation and safe to allow.
SAFE_TABLE_FUNCTIONS = {"range", "generate_series", "unnest"}

# DuckDB functions sqlglot has no dedicated node for (they parse as
# `Anonymous`), that are pure computation over their arguments. Functions
# sqlglot *does* model (lower, round, date_trunc, regexp_replace, …) are
# ordinary SQL and allowed. Anything else is rejected, because the anonymous
# bucket is exactly where DuckDB's introspection and side doors live:
# `current_setting` (reads configured credentials), `getenv`, `which_secret`,
# `query`/`query_table` (run a SQL string the guard never saw), `read_text`.
_SAFE_ANONYMOUS_FUNCTIONS = {
    # dates and times
    "date_part", "datepart", "date_sub", "now", "get_current_time",
    "current_localtimestamp", "epoch_us", "epoch_ns", "make_timestamp",
    "make_time", "last_day", "dayofmonth", "dayofyear", "weekday", "weekofyear",
    "yearweek", "isodow", "isoyear", "millisecond", "microsecond", "minute",
    "second", "era", "century", "decade", "millennium", "to_days", "to_hours",
    "to_minutes", "to_seconds", "to_months", "to_years", "to_weeks",
    "to_milliseconds", "to_microseconds", "age", "timezone",
    # numbers
    "bit_count", "cbrt", "degrees", "radians", "even", "factorial", "gamma",
    "lgamma", "gcd", "lcm", "isfinite", "isinf", "isnan", "nextafter", "signbit",
    "sign", "xor", "fdiv", "fmod", "round_even", "roundbankers", "log2",
    "pi", "cot", "atan2",
    # strings
    "printf", "ascii", "chr", "instr", "position", "lpad", "rpad", "ltrim",
    "rtrim", "repeat", "reverse", "strlen", "ord", "unicode", "suffix",
    "prefix", "ends_with", "like_escape", "ilike_escape", "not_like_escape",
    "regexp_split_to_array", "regexp_full_match", "regexp_escape",
    "string_split_regex", "str_split", "string_to_array", "array_to_string",
    "list_to_string", "split", "translate", "nfc_normalize", "strip_accents",
    "bar", "format_bytes", "formatreadabledecimalsize", "formatreadablesize",
    "hamming", "mismatches", "jaccard", "damerau_levenshtein",
    "jaro_similarity", "editdist3", "url_encode", "url_decode", "to_base64",
    "from_base64", "base64", "hex", "unhex", "bin", "unbin", "sha1", "sha256",
    "md5_number", "hash", "concat",
    # lists, maps and structs
    "list_sum", "list_avg", "list_min", "list_max", "list_count", "list_aggregate",
    "list_aggr", "array_aggregate", "list_sort", "list_reverse_sort",
    "array_sort", "list_distinct", "array_distinct", "list_unique",
    "list_filter", "array_filter", "list_reduce", "array_reduce", "list_apply",
    "array_apply", "list_slice", "array_slice", "list_extract", "list_element",
    "array_extract", "list_position", "list_indexof", "array_position",
    "list_has", "array_has", "list_has_any", "list_has_all", "list_concat",
    "list_cat", "array_concat", "array_cat", "list_append", "array_append",
    "list_prepend", "array_prepend", "flatten", "list_zip", "list_resize",
    "list_select", "list_where", "list_grade_up", "len", "cardinality",
    "map", "map_values", "map_entries", "map_extract", "map_from_entries",
    "element_at", "struct_insert", "row", "generate_subscripts",
    # aggregates
    "histogram", "quantile", "quantile_disc", "approx_quantile", "mad",
    "kurtosis", "skewness", "entropy", "product", "fsum", "sumkahan",
    "kahan_sum", "favg", "bit_and", "bit_or", "bit_xor", "bool_or",
    "bitstring_agg", "arg_min_null", "arg_max_null", "argmin", "argmax",
    "max_by", "min_by", "regr_slope", "regr_intercept", "regr_r2",
    "regr_count", "regr_avgx", "regr_avgy", "covar_pop", "covar_samp",
    "var_pop", "var_samp", "stddev_pop", "stddev_samp", "count_if", "countif",
    "group_concat", "listagg",
    # window helpers
    "percent_rank", "cume_dist", "nth_value", "first_value", "last_value",
    # misc pure functions
    "pg_typeof", "setseed", "greatest_common_divisor", "least_common_multiple",
    "if", "iff", "ifnull", "nvl", "error", "range", "generate_series",
}


@dataclass
class GuardResult:
    ok: bool
    error: str | None = None


def check(sql: str, allowed_tables: list[str]) -> GuardResult:
    """Classify one statement for server-side execution.

    `allowed_tables` are the dataset names bound into the session as views.
    """
    try:
        statements = sqlglot.parse(sql, read="duckdb")
    except sqlglot.errors.ParseError as e:
        detail = e.errors[0]["description"] if e.errors else str(e)
        return GuardResult(False, f"SQL does not parse: {detail}")

    statements = [s for s in statements if s is not None]
    if len(statements) != 1:
        # Multi-statement is how you smuggle a second, unchecked command past a
        # check that only looks at the first one.
        return GuardResult(False, "Expected exactly one SQL statement")

    statement = statements[0]
    if not isinstance(statement, _READ_ONLY_ROOTS):
        return GuardResult(
            False, f"Only read-only SELECT queries can run on the server, got {_kind(statement)}"
        )

    # A SELECT root can still hide a write in a subquery or a CTE body.
    for node in statement.walk():
        if _is_write(node):
            return GuardResult(False, f"Statement contains a non-read operation: {_kind(node)}")

    allowed = {t.lower() for t in allowed_tables}

    for func in statement.find_all(exp.Func):
        problem = _function_problem(func)
        if problem:
            return GuardResult(False, problem)

    # Allowlist, not blocklist. Every FROM source must be a plain identifier we
    # bound into the session. A table function (`read_csv(...)`, `read_parquet(
    # 's3://...')`, `glob(...)`) parses as a Table whose `this` is *not* an
    # Identifier — matching on name alone would skip it, since its `.name` is "".
    for table in statement.find_all(exp.Table):
        source = table.this

        if isinstance(source, exp.Identifier):
            # `main.orders`, `other_db.t`: only the bare names we bound are
            # sources, so any qualifier is either redundant or an escape route.
            if table.args.get("db") or table.args.get("catalog"):
                return GuardResult(False, f"Qualified table names are not allowed: {table.sql()}")
            name = table.name.lower()
            if name in visible_ctes(table) or name in allowed:
                continue
            return GuardResult(False, f"Unknown or unavailable table: {table.name}")

        func = function_name(source)
        if func in SAFE_TABLE_FUNCTIONS:
            continue
        if func in _FILE_FUNCTIONS:
            return GuardResult(
                False,
                f"{func}() cannot be used on the server; query the dataset by name instead",
            )
        return GuardResult(
            False,
            f"Only bound datasets can be queried on the server, got {func or 'an expression'}",
        )

    return GuardResult(True)


def visible_ctes(table: exp.Table) -> set[str]:
    """CTE names that a table reference can actually resolve to.

    Collecting every CTE in the statement is wrong: a CTE defined inside a
    nested subquery doesn't exist for the outer query, so DuckDB resolves an
    outer reference with that name to something else — a quoted file path, for
    instance. Walk outwards instead and collect only the WITH clauses whose
    scope contains the reference: all of a WITH's CTEs are visible from its
    query's body, but from inside CTE *i* only the ones before it (and *i*
    itself when the WITH is recursive).
    """
    visible: set[str] = set()
    previous: exp.Expression = table
    child: exp.Expression = table
    node = table.parent
    while node is not None:
        with_ = node.args.get("with_") or node.args.get("with")
        if isinstance(with_, exp.With):
            ctes = list(with_.expressions)
            if child is with_:
                # We came up through one of this WITH's own CTE bodies; `child`
                # is the With node, so find which CTE we were in.
                inner = previous
                index = next((i for i, cte in enumerate(ctes) if cte is inner), len(ctes))
                stop = index + 1 if with_.args.get("recursive") else index
                visible.update(cte.alias_or_name.lower() for cte in ctes[:stop])
            else:
                visible.update(cte.alias_or_name.lower() for cte in ctes)
        previous = child
        child = node
        node = node.parent
    return visible


def _function_problem(func: exp.Func) -> str | None:
    """Why a function call can't run on the server, or None if it can."""
    if isinstance(func, exp.Anonymous):
        name = func.this.lower() if isinstance(func.this, str) else ""
        if name in _SAFE_ANONYMOUS_FUNCTIONS:
            return None
        if name in _FILE_FUNCTIONS:
            return f"{name}() cannot be used on the server; query the dataset by name instead"
        return f"{name or 'This function'}() is not available on the server"
    # Dedicated read nodes sqlglot models (read_csv, read_parquet) are file
    # access wherever they appear.
    if _CLASS_TO_FUNCTION.get(type(func).__name__) in _FILE_FUNCTIONS:
        name = _CLASS_TO_FUNCTION[type(func).__name__]
        return f"{name}() cannot be used on the server; query the dataset by name instead"
    return None


def function_name(node: exp.Expression | None) -> str:
    """The callable name behind a table source, lowercased.

    sqlglot gives some table functions dedicated node classes (`ReadCSV`,
    `ReadParquet`, `GenerateSeries`) and leaves the rest as `Anonymous`.
    """
    if node is None:
        return ""
    if isinstance(node, exp.Anonymous) and isinstance(node.this, str):
        return node.this.lower()
    return _CLASS_TO_FUNCTION.get(type(node).__name__, type(node).__name__.lower())


# Dedicated sqlglot node classes -> the DuckDB function they represent.
_CLASS_TO_FUNCTION = {
    "ReadCSV": "read_csv",
    "ReadParquet": "read_parquet",
    "GenerateSeries": "generate_series",
    "Explode": "unnest",
    "Unnest": "unnest",
}


_WRITE_NODE_NAMES = (
    "Insert",
    "Update",
    "Delete",
    "Create",
    "Drop",
    "Alter",
    "Copy",
    "Command",  # ATTACH / INSTALL / LOAD / PRAGMA / EXPORT / CALL land here
    "Set",
    "Use",
    "Merge",
    "Grant",
    "Attach",
    "Detach",
    "Pragma",
    "Transaction",
    "Commit",
    "Rollback",
)
# Resolved by name: sqlglot adds and renames node classes between versions, and
# a missing attribute here must not silently drop a rule.
_WRITE_NODES = tuple(
    node for node in (getattr(exp, name, None) for name in _WRITE_NODE_NAMES) if node is not None
)


def _is_write(node: exp.Expression) -> bool:
    return isinstance(node, _WRITE_NODES)


def _kind(node: exp.Expression) -> str:
    # `exp.Command` carries the raw keyword (ATTACH, PRAGMA, ...) in `this`.
    if isinstance(node, exp.Command) and isinstance(node.this, str):
        return node.this.upper()
    return node.key.upper()


def inject_limit(sql: str, max_rows: int) -> tuple[str, bool]:
    """Cap the result size in the query itself.

    Returns `(sql, limit_was_added)`. A query that already asks for fewer rows is
    left alone; anything else gets `LIMIT max_rows + 1` so the engine can tell
    "exactly full" from "truncated".
    """
    try:
        statement = sqlglot.parse_one(sql, read="duckdb")
    except sqlglot.errors.ParseError:
        return sql, False

    existing = statement.args.get("limit")
    if existing is not None:
        try:
            if int(existing.expression.this) <= max_rows:
                return statement.sql(dialect="duckdb"), False
        except (AttributeError, TypeError, ValueError):
            pass  # Non-literal LIMIT (expression, parameter): impose our own.

    capped = statement.limit(max_rows + 1)
    return capped.sql(dialect="duckdb"), True
