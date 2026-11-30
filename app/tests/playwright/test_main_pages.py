import os
import re

import pytest
from playwright.sync_api import expect


BASE_URL = os.getenv("PLAYWRIGHT_BASE_URL", "http://127.0.0.1:5000").rstrip("/")


def heatmap_state(page):
    return page.locator("#compare-heatmap").evaluate(
        """el => {
            if (!el.data || !el.layout) return null;

            return {
                dataRevision: el.layout.datarevision || null,
                title: el.layout.title?.text || null,
                xLength: el.data[0]?.x?.length || 0,
                yLength: el.data[0]?.y?.length || 0,
                zSample: JSON.stringify(el.data[0]?.z || []).slice(0, 500),
            };
        }"""
    )


def wait_for_heatmap_state_change(page, previous_state):
    page.wait_for_function(
        """previous => {
            const el = document.querySelector("#compare-heatmap");
            if (!el || !el.data || !el.layout) return false;

            const current = {
                title: el.layout.title?.text || null,
                xLength: el.data[0]?.x?.length || 0,
                yLength: el.data[0]?.y?.length || 0,
                zSample: JSON.stringify(el.data[0]?.z || []).slice(0, 500),
            };

            return JSON.stringify(current) !== JSON.stringify(previous);
        }""",
        arg=previous_state,
        timeout=10_000,
    )

@pytest.mark.parametrize(
    ("path", "heading"),
    [
        ("/", "Phenotype Data Overview"),
        ("/explore/", "Single-Endpoint View"),
        ("/compare/", "Multi-Endpoint View"),
        ("/experiments/", "Experiment Records"),
    ],
)

def test_main_pages_render(page, path, heading):
    page.goto(f"{BASE_URL}{path}", wait_until="domcontentloaded")

    expect(page).to_have_title("PrecisionTox Phenotype")
    expect(page.get_by_role("heading", name=heading)).to_be_visible()


def test_navbar(page):
    page.goto(f"{BASE_URL}/", wait_until="domcontentloaded")

    def open_phenotype_menu():
        page.get_by_role("button", name="Phenotype Data").click()

    open_phenotype_menu()
    page.get_by_role("menuitem", name=re.compile(r"^Single-Endpoint View")).click()
    expect(page).to_have_url(f"{BASE_URL}/explore/")
    expect(page.get_by_role("heading", name="Single-Endpoint View")).to_be_visible()

    open_phenotype_menu()
    page.get_by_role("menuitem", name=re.compile(r"^Multi-Endpoint View")).click()
    expect(page).to_have_url(f"{BASE_URL}/compare/")
    expect(page.get_by_role("heading", name="Multi-Endpoint View")).to_be_visible()

    open_phenotype_menu()
    page.get_by_role("menuitem", name=re.compile(r"^Experiment Records")).click()
    expect(page).to_have_url(f"{BASE_URL}/experiments/")
    expect(page.get_by_role("heading", name="Experiment Records")).to_be_visible()

    open_phenotype_menu()
    page.get_by_role("menuitem", name=re.compile(r"^Overview")).click()
    expect(page).to_have_url(f"{BASE_URL}/")
    expect(page.get_by_role("heading", name="Phenotype Data Overview")).to_be_visible()


def test_explore_options_selectors(page):
    # Go to "Explore" page
    page.goto(f"{BASE_URL}/explore/", wait_until="domcontentloaded")

    # Find dropdown option selectors 
    organism_select = page.locator("#organism-select")
    category_select = page.locator("#category-select")
    endpoint_select = page.locator("#endpoint-select")
    chemical_select = page.locator("#chemical-select")

    # Check default dropdowns statuses
    expect(organism_select).to_be_enabled()
    expect(category_select).to_be_disabled()
    expect(endpoint_select).to_be_disabled()
    expect(chemical_select).to_be_disabled()

    # Check organisms options, select first
    organism_count = organism_select.locator("option").count()
    assert organism_count > 1
    organism_select.select_option(index=1)

    # Check status change, select first option
    expect(category_select).to_be_enabled()
    category_select.select_option(index=1)
    
    # Check status change, then pick two endpoints in the endpoint typeahead
    expect(endpoint_select).to_be_enabled()
    page.locator("#endpoint-select-ts-control").click()
    endpoint_options = page.locator("#endpoint-select-ts-dropdown .option")
    endpoint_options.first.wait_for()
    n_endpoints = min(endpoint_options.count(), 2)  # some categories have a single endpoint
    for _ in range(n_endpoints):
        endpoint_options.first.click()
    page.keyboard.press("Escape")
    expect(page.locator("#endpoint-select + .ts-wrapper .item")).to_have_count(n_endpoints)
    if n_endpoints > 1:
        expect(page.locator("#focus-endpoint-field")).to_be_visible()

    # Check status change, then pick two chemicals in the chemical typeahead
    expect(chemical_select).to_be_enabled()
    page.locator("#chemical-select-ts-control").click()
    chemical_options = page.locator("#chemical-select-ts-dropdown .option")
    chemical_options.first.click()
    chemical_options.first.click()
    page.keyboard.press("Escape")
    expect(page.locator("#chemical-select + .ts-wrapper .item")).to_have_count(2)

    # One row header per selected chemical in the dose-response grid
    expect(page.locator("#dose-response-container .dose-matrix-row-header")).to_have_count(2)

    # Check info cards change
    expect(page.locator("#organism-info .info-row")).to_have_count(4)
    expect(page.locator("#category-info .info-row")).to_have_count(3)
    expect(page.locator("#endpoint-info .info-row")).to_have_count(6)


def test_compare_endpoint_chip_selection(page):
    page.goto(f"{BASE_URL}/compare/", wait_until="domcontentloaded")

    endpoint_select = page.locator("#compare-endpoint-select")
    selection_box = page.locator("#compare-endpoint-selection")
    chips = page.locator(".endpoint-chip")

    expect(selection_box).to_be_hidden()

    page.locator("#compare-organism-select").select_option(index=1)
    expect(endpoint_select).to_be_enabled()

    options = endpoint_select.locator("option")
    n_endpoints = options.count() - 1
    assert n_endpoints >= 2

    # Plain clicks accumulate: no Ctrl/Cmd needed to build a multi-endpoint selection
    options.nth(1).click()
    expect(chips).to_have_count(1)
    options.nth(2).click()
    expect(chips).to_have_count(2)
    expect(page.locator("#compare-endpoint-selection-count")).to_have_text("2 endpoints selected")

    # Clicking a selected endpoint again removes it
    options.nth(2).click()
    expect(chips).to_have_count(1)

    # The chip's X button deselects it
    options.nth(2).click()
    expect(chips).to_have_count(2)
    chips.first.locator(".endpoint-chip-remove").click()
    expect(chips).to_have_count(1)

    # "Clear all" empties the selection and hides the box
    page.locator("#compare-clear-endpoints-btn").click()
    expect(chips).to_have_count(0)
    expect(selection_box).to_be_hidden()


def test_compare_full_funcionality(page):
    # Go to "Compare" page
    page.goto(f"{BASE_URL}/compare/", wait_until="domcontentloaded")

    # Check dropdown option selectors sequentially
    organism_select = page.locator("#compare-organism-select")
    category_select = page.locator("#compare-category-select")
    endpoint_select = page.locator("#compare-endpoint-select")

    # Check default dropdowns statuses
    expect(organism_select).to_be_enabled()
    expect(category_select).to_be_disabled()
    expect(endpoint_select).to_be_disabled()

    # Check organisms options, select first
    organism_count = organism_select.locator("option").count()
    assert organism_count > 1
    organism_select.select_option(index=1)

    # Check status change, select first option
    expect(category_select).to_be_enabled()
    category_select.select_option(index=1)
    
    # Check status change, select first option
    expect(endpoint_select).to_be_enabled()
    endpoint_select.select_option(index=1)

    # Endpoints are a multi-select: selections only take effect once applied
    apply_endpoints_btn = page.get_by_role("button", name="Apply endpoints")
    expect(apply_endpoints_btn).to_be_enabled()
    apply_endpoints_btn.click()

    # Check info cards change
    expect(page.locator("#organism-info .info-row")).to_have_count(4)
    expect(page.locator("#category-info .info-row")).to_have_count(3)
    expect(page.locator("#endpoint-info .info-row")).to_have_count(6)

    # Check heatmap is rendered
    heatmap = page.locator("#compare-heatmap")
    expect(heatmap).to_be_visible()
    expect(heatmap.locator("svg.main-svg").first).to_be_visible(timeout=10_000)

    # Check heatmap options and heatmap state changes
    metric_select = page.locator("#compare-metric-select")
    cluster_select = page.locator("#compare-clustering-select")
    toxicity_select = page.locator("#compare-toxicity-category-select")
    chem_group_select = page.locator("#compare-rr-group-select")

    before_metric = heatmap_state(page)
    metric_select.select_option(index=2)
    wait_for_heatmap_state_change(page, before_metric)

    before_cluster = heatmap_state(page)
    cluster_select.select_option(index=2)
    wait_for_heatmap_state_change(page, before_cluster)

    before_toxicity = heatmap_state(page)
    toxicity_select.select_option(index=1)
    wait_for_heatmap_state_change(page, before_toxicity)

    before_group = heatmap_state(page)
    chem_group_select.select_option(index=1)
    wait_for_heatmap_state_change(page, before_group)

    # Check tabs
    pca_tab = page.get_by_role("tab", name="PCA")
    records_tab = page.get_by_role("tab", name="Database records")
    heatmap_tab = page.get_by_role("tab", name="Heatmap")

    pca_tab.click()
    expect(pca_tab).to_have_attribute("aria-selected", "true")
    expect(page.locator("#compare-panel-pca")).to_be_visible()

    pca_chart = page.locator("#compare-pca")
    expect(pca_chart).to_be_visible()
    expect(pca_chart.locator("svg.main-svg").first).to_be_visible(timeout=10_000)

    records_tab.click()
    expect(records_tab).to_have_attribute("aria-selected", "true")
    expect(page.locator("#compare-panel-records")).to_be_visible()

    records_table = page.locator("#compare-table")
    expect(records_table).to_be_visible()
    expect(records_table.locator("tbody tr").first).to_be_visible(timeout=10_000)

    heatmap_tab.click()
    expect(heatmap_tab).to_have_attribute("aria-selected", "true")
    expect(page.locator("#compare-panel-heatmap")).to_be_visible()
