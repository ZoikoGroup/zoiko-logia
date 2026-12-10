"""Platform bugs list, Bug 5 (Dec 2026): "what is this platform about" was
answered from unrelated indexed documents (the Lattes Platform, ELISE Search
and Match) and still shown as source grounded."""
import pytest

from app.orchestration.professional_boundary import PLATFORM_ANSWER, asks_about_platform


@pytest.mark.parametrize("query", [
    "what is this platform about", "What is this platform about?", "what is zoikologia",
    "What is ZoikoLogia platform?", "tell me about this platform", "what does this app do?",
    "who are you", "what is kriton", "hi, what is this platform for?", "Explain Zoikologia", "what can kriton do",
])
def test_questions_about_the_platform_get_its_own_description(query):
    assert asks_about_platform(query)


@pytest.mark.parametrize("query", [
    "what is the Lattes platform", "what is a platform business",
    "what is this platform's VAT treatment under UK law", "what is depreciation",
    "tell me about IFRS 16", "what is the platform economy", "what are your sources for this?",
])
def test_other_questions_are_not_platform_questions(query):
    assert not asks_about_platform(query)


def test_with_a_file_attached_only_the_platform_name_counts():
    # "This platform" may be one the uploaded file describes.
    assert not asks_about_platform("what is this platform about", has_documents=True)
    assert asks_about_platform("what is zoikologia", has_documents=True)


def test_the_description_is_about_accounting_tax_and_audit():
    assert "accounting, tax, audit and finance platform" in PLATFORM_ANSWER
    assert "Lattes" not in PLATFORM_ANSWER
