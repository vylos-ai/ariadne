# The template's app fixtures need a live Postgres and the template's .env, so
# they live in tests/app_fixtures.py and are pulled in only by the test packages
# that use them. Keeping them out of tests/conftest.py is what lets
# tests/ariadne/ (the transplanted domain suite, task 0042) run without a
# database. `pytest_plugins` is not allowed in a non-root conftest, hence the
# star import.
from tests.app_fixtures import *  # noqa: F403
