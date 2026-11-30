let exploreTable = null;
let exploreTableShowAll = false;
let doseResponseRequestId = 0;

// Typeahead multi-selects (Tom Select) for endpoints and chemicals. Programmatic
// updates pass silent=true so they do not trigger a refresh; only user edits do.
function createPicker(selector, placeholder, noResultsText) {
    return new TomSelect(selector, {
        plugins: ["remove_button"],
        valueField: "value",
        labelField: "text",
        searchField: ["text", "value"],
        maxOptions: null,
        hideSelected: true,
        closeAfterSelect: false,
        placeholder: placeholder,
        render: {
            no_results: () => `<div class="no-results">${noResultsText}</div>`
        }
    });
}

const endpointPicker = createPicker("#endpoint-select", "Type to search endpoints...", "No matching endpoints");
const chemicalPicker = createPicker("#chemical-select", "Type to search chemicals...", "No matching chemicals");

// Replace a picker's options, keeping the selected values that are still available.
function setPickerOptions(picker, options, keepValues) {
    keepValues = [...keepValues];  // getValue() returns Tom Select's live array
    // Tom Select ignores setValue() while disabled, so re-enable around it
    const wasDisabled = picker.isDisabled;
    if (wasDisabled) picker.enable();
    picker.clear(true);
    picker.clearOptions();
    picker.addOptions(options);
    picker.setValue(keepValues.filter(value => picker.options[value]), true);
    if (wasDisabled) picker.disable();
}

function getSelections() {
    const endpoint_names = [...endpointPicker.getValue()];
    const focus = document.getElementById("focus-endpoint-select").value;
    return {
        organism_id: document.getElementById("organism-select").value,
        effect_type: document.getElementById("category-select").value,
        endpoint_names: endpoint_names,
        // Endpoint used by the info card, distribution and ranking
        endpoint_name: endpoint_names.includes(focus) ? focus : (endpoint_names[0] || ""),
        ptx_codes: [...chemicalPicker.getValue()]
    };
}

function chemicalLabelOf(ptxCode) {
    const option = chemicalPicker.options[ptxCode];
    return option ? option.text : `PTX code ${ptxCode}`;
}

function endpointLabelOf(endpointName) {
    const option = endpointPicker.options[endpointName];
    return option ? option.text : endpointName;
}

// Rebuild the "endpoint for distribution & ranking" select from the selected endpoints.
function updateFocusEndpointSelect(preferred) {
    const field = document.getElementById("focus-endpoint-field");
    const select = document.getElementById("focus-endpoint-select");
    const endpointNames = [...endpointPicker.getValue()];
    const current = preferred || select.value;

    select.replaceChildren(...endpointNames.map(name => new Option(endpointLabelOf(name), name)));
    if (endpointNames.includes(current)) {
        select.value = current;
    }
    field.hidden = endpointNames.length < 2;
}

function getRankingMode() {
    return document.getElementById("ranking-mode-select").value || "mean_response";
}

function updateExposureUnitWarning(unitCheck) {
    const warningBox = document.getElementById("exposure-unit-warning");
    if (!unitCheck || !unitCheck.has_mixed_units) {
        warningBox.hidden = true;
        warningBox.textContent = "";
        return;
    }

    const units = (unitCheck.units || []).map(unit => String(unit));
    warningBox.replaceChildren();
    const title = document.createElement("strong");
    title.textContent = "Exposure concentration unit warning: ";
    warningBox.append(
        title,
        `this endpoint contains records with multiple chemical exposure concentration units (${units.join(", ")}). `,
        "Ranking and dose-response plots compare raw concentration values, so interpret these results with care."
    );
    warningBox.hidden = false;
}

function applyHeaderTooltips(api) {
    const tableElement = document.getElementById("explore-table");
    const columnDescriptions = JSON.parse(tableElement.dataset.columnDescriptions || "{}");
    const visibleHeader = $(api.table().container()).find('.dataTables_scrollHead thead tr:first-child th');

    visibleHeader.each(function() {
        const headerText = $(this).text().trim();
        if (columnDescriptions[headerText]) {
            $(this).attr('title', columnDescriptions[headerText]);
        }
    });
}

function updateUrlFromSelections() {
    const { organism_id, effect_type, endpoint_names, endpoint_name, ptx_codes } = getSelections();
    const params = new URLSearchParams();

    if (organism_id) params.set("organism_id", organism_id);
    if (effect_type) params.set("effect_type", effect_type);
    endpoint_names.forEach(name => params.append("endpoint_name", name));
    if (endpoint_name && endpoint_name !== endpoint_names[0]) params.set("focus_endpoint", endpoint_name);
    ptx_codes.forEach(code => params.append("ptx_code", code));
    if (getRankingMode() !== "mean_response") params.set("ranking_mode", getRankingMode());
    if (document.getElementById("dose-log-scale").checked) params.set("log_x", "1");
    if (document.getElementById("dose-by-batch").checked) params.set("by_batch", "1");
    if (document.getElementById("dose-shared-y").checked) params.set("shared_y", "1");

    const newUrl = `${window.location.pathname}?${params.toString()}`;
    window.history.replaceState({}, "", newUrl);
}

function applySelectionsFromUrl() {
    const params = new URLSearchParams(window.location.search);

    const organism_id = params.get("organism_id") || "";
    const effect_type = params.get("effect_type") || "";
    const endpoint_names = params.getAll("endpoint_name").filter(Boolean);
    const focus_endpoint = params.get("focus_endpoint") || "";
    // Repeated (?ptx_code=1&ptx_code=2) or comma-separated (?ptx_code=1,2)
    const ptx_codes = params.getAll("ptx_code")
        .flatMap(value => value.split(","))
        .map(value => value.trim())
        .filter(Boolean);
    const ranking_mode = params.get("ranking_mode") || "mean_response";
    const log_x = params.get("log_x") === "1";

    document.getElementById("organism-select").value = organism_id;
    if ([...document.getElementById("ranking-mode-select").options].some(opt => opt.value === ranking_mode)) {
        document.getElementById("ranking-mode-select").value = ranking_mode;
    }
    document.getElementById("dose-log-scale").checked = log_x;
    document.getElementById("dose-by-batch").checked = params.get("by_batch") === "1";
    document.getElementById("dose-shared-y").checked = params.get("shared_y") === "1";

    return { effect_type, endpoint_names, focus_endpoint, ptx_codes };
}

// Organism|category the endpoint picker's options were last built for. The
// endpoint list does not depend on the selected endpoints, so it is not rebuilt
// (which would close its dropdown) while the user is picking endpoints.
let endpointOptionsKey = null;

async function loadOptions() {
    const organismId = document.getElementById("organism-select").value;
    const currentCategory = document.getElementById("category-select").value;
    const currentEndpoints = [...endpointPicker.getValue()];
    const currentChemicals = [...chemicalPicker.getValue()];

    const categorySelect = document.getElementById("category-select");

    if (!organismId) {
        categorySelect.innerHTML = '<option value="">All</option>';
        setPickerOptions(endpointPicker, [], []);
        setPickerOptions(chemicalPicker, [], []);
        updateFocusEndpointSelect();
        endpointOptionsKey = null;
        categorySelect.disabled = true;
        endpointPicker.disable();
        chemicalPicker.disable();
        return;
    }

    const newEndpointOptionsKey = `${organismId}|${currentCategory}`;
    const rebuildEndpoints = newEndpointOptionsKey !== endpointOptionsKey;

    categorySelect.disabled = true;
    if (rebuildEndpoints) endpointPicker.disable();
    chemicalPicker.disable();

    const params = new URLSearchParams({ organism_id: organismId });
    if (currentCategory) params.append("effect_type", currentCategory);
    currentEndpoints.forEach(name => params.append("endpoint_name", name));

    const response = await fetch(`${window.APP_ROOT}/api/explore/options?${params.toString()}`);
    const data = await response.json();

    categorySelect.innerHTML =
        '<option value="">Select endpoint category...</option>' +
        data.categories.map(x => `<option value="${x.effect_type}">${x.effect_type}</option>`).join("");

    // Endpoints are only offered once a category is chosen (the per-endpoint
    // queries are scoped to one category).
    if (rebuildEndpoints) {
        setPickerOptions(endpointPicker, currentCategory ? data.endpoints.map(x => ({
            value: x.endpoint_name,
            text: x.endpoint_display_name || x.endpoint_name
        })) : [], currentEndpoints);
        endpointOptionsKey = newEndpointOptionsKey;
    }
    updateFocusEndpointSelect();

    setPickerOptions(chemicalPicker, data.chemicals.map(x => ({
        value: String(x.ptx_code),
        text: `[${x.full_ptx_code}] ${x.name}`
    })), currentChemicals);

    categorySelect.disabled = false;
    if (rebuildEndpoints && currentCategory) endpointPicker.enable();
    chemicalPicker.enable();

    // Restore selected values if still valid
    if ([...categorySelect.options].some(opt => opt.value === currentCategory)) {
        categorySelect.value = currentCategory;
    }

}

async function loadInfoPanels() {
    const { organism_id, effect_type, endpoint_name } = getSelections();

    const organismBox = document.getElementById("organism-info");
    const categoryBox = document.getElementById("category-info");
    const endpointBox = document.getElementById("endpoint-info");

    if (!organism_id) {
        organismBox.innerHTML = '<span class="text-muted">Select an organism.</span>';
        categoryBox.innerHTML = '<span class="text-muted">Select an endpoint category.</span>';
        endpointBox.innerHTML = '<span class="text-muted">Select an endpoint.</span>';
        updateExposureUnitWarning(null);
        return;
    }

    const params = new URLSearchParams({ organism_id });
    if (effect_type) params.append("effect_type", effect_type);
    if (endpoint_name) params.append("endpoint_name", endpoint_name);

    const response = await fetch(`${window.APP_ROOT}/api/explore/info?${params.toString()}`);
    const data = await response.json();
    updateExposureUnitWarning(data.exposure_unit_check);

    if (data.organism) {
        organismBox.innerHTML = `
            <div class="info-row"><span class="info-label">Scientific name:</span><strong> ${data.organism.scientific_name || ""}</strong></div>
            <div class="info-row"><span class="info-label">Biosystem code:</span> ${data.organism.biosystem_code || ""}</div>
            <div class="info-row"><span class="info-label">UniProt acronym:</span> ${data.organism.uniprot_acronym || ""}</div>
            <div class="info-row"><span class="info-label">NCBI tax ID:</span> ${data.organism.ncbi_tax_id || ""}</div>
        `;
    } else {
        organismBox.innerHTML = "No organism information available.";
    }

    if (data.category) {
        categoryBox.innerHTML = `
            <div class="info-row"><span class="info-label">Category:</span><strong> ${data.category.effect_type || ""}</strong></div>
            <div class="info-row"><span class="info-label">Description:</span> ${data.category.type_description || ""}</div>
            <div class="info-row"><span class="info-label">Number of endpoints:</span> ${data.category.n_endpoints || 0}</div>
        `;
    } else {
        categoryBox.innerHTML = "Select an endpoint category.";
    }

    if (data.endpoint) {
        endpointBox.innerHTML = `
            <div class="info-row"><span class="info-label">Display name:</span><strong> ${data.endpoint.display_name || ""} </strong></div>
            <div class="info-row"><span class="info-label">Original name:</span> ${data.endpoint.name || ""}</div>
            <div class="info-row"><span class="info-label">Ontology term:</span> ${data.endpoint.ontology_term || ""}</div>
            <div class="info-row"><span class="info-label">Description:</span> ${data.endpoint.description || ""}</div>
            <div class="info-row"><span class="info-label">Unit:</span> ${data.endpoint.unit || ""}</div>
            <div class="info-row"><span class="info-label">Data type:</span> ${data.endpoint.data_type || ""}</div>
        `;
    } else {
        endpointBox.innerHTML = "Select an endpoint.";
    }
}

async function loadHistogram() {
    const { organism_id, effect_type, endpoint_name } = getSelections();

    if (!organism_id || !effect_type || !endpoint_name) {
        Plotly.newPlot("histogram", [], {
            title: {
                text: "Select organism, endpoint category and endpoint",
                font: {
                    size: 14
                }
            },
            xaxis: { visible: false },
            yaxis: { visible: false }
        }, { responsive: true });
        return;
    }

    const params = new URLSearchParams({ organism_id, effect_type, endpoint_name });
    const response = await fetch(`${window.APP_ROOT}/api/explore/histogram?${params.toString()}`);
    const data = await response.json();

    const traces = [
        {
            x: data.control_values,
            type: "histogram",
            histnorm: "probability density",
            name: `Control (n=${data.n_control})`,
            opacity: 0.6
        },
        {
            x: data.exposure_values,
            type: "histogram",
            histnorm: "probability density",
            name: `Exposure (n=${data.n_exposure})`,
            opacity: 0.6
        }
    ];

    const shapes = [];
    if (data.control_mean !== null) {
        shapes.push({
            type: "line",
            x0: data.control_mean,
            x1: data.control_mean,
            y0: 0,
            y1: 1,
            xref: "x",
            yref: "paper",
            line: { dash: "dash", width: 2 }
        });
    }
    if (data.exposure_mean !== null) {
        shapes.push({
            type: "line",
            x0: data.exposure_mean,
            x1: data.exposure_mean,
            y0: 0,
            y1: 1,
            xref: "x",
            yref: "paper",
            line: { dash: "dot", width: 2 }
        });
    }

    let xTitle = data.endpoint_label || "Endpoint value";
    if (data.endpoint_unit) {
        xTitle = `${xTitle} (${data.endpoint_unit})`;
    }

    Plotly.newPlot("histogram", traces, {
        title: "Endpoint distribution",
        barmode: "overlay",
        xaxis: { title: xTitle },
        yaxis: { title: "Density" },
        shapes: shapes,
        margin: { l: 60, r: 20, t: 50, b: 60 }
    }, { responsive: true });
}

async function loadRanking() {
    const { organism_id, effect_type, endpoint_name } = getSelections();
    const rankingMode = getRankingMode();

    if (!organism_id || !effect_type || !endpoint_name) {
        Plotly.newPlot("ranking-plot", [], {
            title: {
                text: "Select organism, endpoint category and endpoint",
                font: {
                    size: 14
                }
            },
            xaxis: { visible: false },
            yaxis: { visible: false }
        }, { responsive: true });
        return;
    }

    const params = new URLSearchParams({ organism_id, effect_type, endpoint_name, ranking_mode: rankingMode });
    const response = await fetch(`${window.APP_ROOT}/api/explore/ranking?${params.toString()}`);
    const data = await response.json();

    if (!data.rows.length) {
        Plotly.newPlot("ranking-plot", [], {
            title: "No ranking data available for the selected filters",
            xaxis: { visible: false },
            yaxis: { visible: false }
        }, { responsive: true });
        return;
    }

    const labels = data.rows.map(r => `[${r.full_ptx_code}] ${r.chemical_name}`);
    const values = data.rows.map(r => r.mean_value);

    let yTitle = data.endpoint_label || "Endpoint value";
    if (data.endpoint_unit) {
        yTitle = `${yTitle} (${data.endpoint_unit})`;
    }

    const rankingTitles = {
        mean_response: "Chemicals ranked by mean response",
        pod: "Chemicals ranked by empirical point of departure",
        max_response: "Chemicals ranked by maximum recorded response",
        response_at_max: "Chemicals ranked by response at highest tested concentration"
    };

    Plotly.newPlot("ranking-plot", [{
        x: labels,
        y: values,
        type: "bar"
    }], {
        title: rankingTitles[rankingMode] || "Chemical ranking",
        xaxis: { title: "Chemical", tickangle: -45, automargin: true },
        yaxis: { title: yTitle },
        margin: { l: 60, r: 20, t: 50, b: 180 }
    }, { responsive: true });
}

function showDoseResponsePlaceholder(container, message) {
    container.innerHTML = '<div id="dose-response-empty" class="chart-box chart-box-placeholder"></div>';
    Plotly.newPlot("dose-response-empty", [], {
        title: { text: message, font: { size: 14 } },
        xaxis: { visible: false },
        yaxis: { visible: false }
    }, { responsive: true });
}

const NO_DURATION = "No duration specified";

function durationSortKey(label) {
    if (label === NO_DURATION) return Number.POSITIVE_INFINITY;
    const match = label.match(/[-+]?\d*\.?\d+/);
    return match ? parseFloat(match[0]) : Number.POSITIVE_INFINITY;
}

function compareDurations(a, b) {
    const ka = durationSortKey(a);
    const kb = durationSortKey(b);
    if (ka !== kb) return ka - kb;
    return a.localeCompare(b);
}

function durationOf(series) {
    return series.duration_label && series.duration_label.trim() !== ""
        ? series.duration_label
        : NO_DURATION;
}

function lightenColor(hex, factor = 0.5) {
    const num = parseInt(hex.slice(1), 16);
    let r = (num >> 16) + Math.floor((255 - (num >> 16)) * factor);
    let g = ((num >> 8) & 0x00FF) + Math.floor((255 - ((num >> 8) & 0x00FF)) * factor);
    let b = (num & 0x0000FF) + Math.floor((255 - (num & 0x0000FF)) * factor);
    return `rgb(${r},${g},${b})`;
}

const DOSE_COLORS = [
    "#1f77b4", "#ff7f0e", "#2ca02c", "#d62728",
    "#9467bd", "#8c564b", "#e377c2", "#7f7f7f",
    "#bcbd22", "#17becf"
];

// Draws one dose-response plot (one chemical, one endpoint, one duration).
function drawDoseResponseCell(divId, seriesList, data, chemicalLabel, endpointLabel, duration) {
    const isLogX = document.getElementById("dose-log-scale").checked;
    const xBaseTitle = data.x_unit ? `Concentration (${data.x_unit})` : "Concentration";
    const xTitle = isLogX ? `log10 ${xBaseTitle}` : xBaseTitle;

    let yTitle = data.endpoint_label || endpointLabel || "Endpoint value";
    if (data.y_unit) {
        yTitle = `${yTitle} (${data.y_unit})`;
    }

    const traces = [];
    seriesList.forEach((series, i) => {
        let seriesLabel = "";
        const color = DOSE_COLORS[i % DOSE_COLORS.length];

        if (seriesList.length > 1) {
            if (series.batch_id) {
                seriesLabel = ` (Batch ID=${series.batch_id}`;
            } else if (series.exp_id) {
                seriesLabel = ` (Exp ID=${series.exp_id}`;
            }

            if (series.experiment_date) {
                seriesLabel += `; Date=${series.experiment_date})`;
            } else {
                seriesLabel += `)`;
            }
        }
        traces.push({
            x: series.x,
            y: series.y,
            error_y: {
                type: "data",
                array: series.sem,
                visible: true
            },
            mode: "lines+markers",
            type: "scatter",
            name: `Exposure${seriesLabel}`,
            line: { color: color },
            marker: { color: color },
            customdata: series.n_conditions,
            hovertemplate:
                "Concentration: %{x}<br>" +
                "Mean: %{y}<br>" +
                "SEM: %{error_y.array}<br>" +
                "N conditions: %{customdata}<extra></extra>"
        });

        if (series.control_mean !== null && series.x.length > 0) {
            const minX = Math.min(...series.x);
            const maxX = Math.max(...series.x);

            traces.push({
                x: [minX, maxX],
                y: [series.control_mean, series.control_mean],
                mode: "lines",
                type: "scatter",
                line: { dash: "dash", color: lightenColor(color, 0.5) },
                name: `Control${seriesLabel}`,
                hovertemplate: `${seriesLabel}<br>Control mean: %{y}<extra></extra>`
            });
        }
    });

    return Plotly.newPlot(divId, traces, {
        title: {
            text: `${chemicalLabel}<br>${endpointLabel} — ${duration}`,
            font: { size: 12 }
        },
        xaxis: {
            title: xTitle,
            type: isLogX ? "log" : "linear"
        },
        yaxis: { title: yTitle },
        margin: { l: 60, r: 20, t: 55, b: 60 },
        legend: {
            orientation: "h",
            y: -0.25
        }
    }, { responsive: true });
}

// Plotted dose-response cells: { id, colIdx, yValues } (yValues include
// mean ± SEM and the control mean, so error bars and control lines fit).
let doseCells = [];

function cellYValues(seriesList) {
    const values = [];
    seriesList.forEach(series => {
        series.y.forEach((y, i) => {
            if (y === null || y === undefined) return;
            const sem = series.sem[i] || 0;
            values.push(y - sem, y + sem);
        });
        if (series.control_mean !== null) values.push(series.control_mean);
    });
    return values.filter(Number.isFinite);
}

// With "Same y-axis range per column", every plot in a column (one endpoint
// and duration, all chemicals) gets the column's combined y range.
function applySharedYRange() {
    const shared = document.getElementById("dose-shared-y").checked;
    const columnRanges = {};

    if (shared) {
        doseCells.forEach(({ colIdx, yValues }) => {
            if (!yValues.length) return;
            const range = columnRanges[colIdx] || [Infinity, -Infinity];
            range[0] = Math.min(range[0], ...yValues);
            range[1] = Math.max(range[1], ...yValues);
            columnRanges[colIdx] = range;
        });
    }

    return Promise.all(doseCells.map(({ id, colIdx }) => {
        if (!document.getElementById(id)) return null;
        const range = columnRanges[colIdx];
        if (!range) return Plotly.relayout(id, { "yaxis.autorange": true });
        const pad = (range[1] - range[0]) * 0.05 || Math.abs(range[0]) * 0.05 || 1;
        return Plotly.relayout(id, { "yaxis.range": [range[0] - pad, range[1] + pad] });
    }));
}

async function fetchDoseResponse(params) {
    const response = await fetch(`${window.APP_ROOT}/api/explore/dose_response?${params.toString()}`);
    return response.json();
}

// Grid of dose-response plots: one row per chemical, one column per
// endpoint and exposure duration (durations seen for that endpoint).
async function loadDoseResponse() {
    const { organism_id, effect_type, endpoint_names, ptx_codes } = getSelections();
    const container = document.getElementById("dose-response-container");
    const requestId = ++doseResponseRequestId;

    if (!organism_id || !effect_type || !endpoint_names.length || !ptx_codes.length) {
        showDoseResponsePlaceholder(container, "Select organism, endpoint category, and one or more endpoints and chemicals");
        return;
    }

    const byBatch = document.getElementById("dose-by-batch").checked;
    const results = {};
    await Promise.all(ptx_codes.flatMap(ptx_code => endpoint_names.map(async endpoint_name => {
        const params = new URLSearchParams({ organism_id, effect_type, endpoint_name, ptx_code });
        if (byBatch) params.set("by_batch", "1");
        results[`${ptx_code}|${endpoint_name}`] = await fetchDoseResponse(params);
    })));

    // A newer selection started while these requests were in flight
    if (requestId !== doseResponseRequestId) return;

    doseCells = [];
    if (!Object.values(results).some(data => data.series.length)) {
        showDoseResponsePlaceholder(container, "No dose-response data available for the selected filters");
        return;
    }

    // Columns: every (endpoint, duration) pair that has data for any chemical
    const columns = endpoint_names.flatMap(endpoint_name => {
        const durations = new Set();
        ptx_codes.forEach(ptx_code => {
            results[`${ptx_code}|${endpoint_name}`].series.forEach(series => durations.add(durationOf(series)));
        });
        return [...durations].sort(compareDurations).map(duration => ({ endpoint_name, duration }));
    });

    const grid = document.createElement("div");
    grid.className = "dose-matrix";
    grid.style.gridTemplateColumns = `repeat(${columns.length}, minmax(340px, 1fr))`;

    columns.forEach(({ endpoint_name, duration }) => {
        const header = document.createElement("div");
        header.className = "dose-matrix-col-header";
        const name = document.createElement("strong");
        name.textContent = endpointLabelOf(endpoint_name);
        const sub = document.createElement("span");
        sub.textContent = duration;
        header.append(name, sub);
        grid.append(header);
    });

    const plotsToDraw = [];
    ptx_codes.forEach((ptx_code, rowIdx) => {
        const chemicalLabel = chemicalLabelOf(ptx_code);
        const rowHeader = document.createElement("h3");
        rowHeader.className = "dose-matrix-row-header";
        rowHeader.textContent = chemicalLabel;
        grid.append(rowHeader);

        columns.forEach(({ endpoint_name, duration }, colIdx) => {
            const data = results[`${ptx_code}|${endpoint_name}`];
            const seriesList = data.series.filter(series => durationOf(series) === duration);
            const cell = document.createElement("div");

            if (!seriesList.length) {
                cell.className = "dose-matrix-empty";
                cell.textContent = "No data for this chemical, endpoint and duration";
            } else {
                cell.id = `dose-response-${rowIdx}-${colIdx}`;
                cell.className = "chart-box chart-box-placeholder";
                plotsToDraw.push([cell.id, seriesList, data, chemicalLabel, endpointLabelOf(endpoint_name), duration]);
                doseCells.push({ id: cell.id, colIdx, yValues: cellYValues(seriesList) });
            }
            grid.append(cell);
        });
    });

    const scroller = document.createElement("div");
    scroller.className = "dose-matrix-scroll";
    scroller.append(grid);
    container.replaceChildren(scroller);
    await Promise.all(plotsToDraw.map(args => drawDoseResponseCell(...args)));
    if (document.getElementById("dose-shared-y").checked) {
        await applySharedYRange();
    }
}


async function loadTable() {
    const { organism_id, effect_type, endpoint_names, ptx_codes } = getSelections();

    if (!organism_id) {
        if (exploreTable) {
            exploreTable.destroy();
            exploreTable = null;
        }
        $('#explore-table tbody').empty();
        return;
    }

    const params = new URLSearchParams({ organism_id });
    if (effect_type) params.append("effect_type", effect_type);
    endpoint_names.forEach(name => params.append("endpoint_name", name));
    ptx_codes.forEach(code => params.append("ptx_code", code));
    if (exploreTableShowAll) params.append("show_all", "1");


    const response = await fetch(`${window.APP_ROOT}/api/explore/table?${params.toString()}`);
    const data = await response.json();

    const note = document.getElementById("explore-table-note");
    const showAllBtn = document.getElementById("show-all-table-btn");

    if (data.is_truncated) {
        note.textContent = "Showing first 5000 records. Click 'Show everything' to load all matching rows.";
        showAllBtn.style.display = "inline-block";
    } else {
        note.textContent = exploreTableShowAll ? "Showing all matching records." : "";
        showAllBtn.style.display = "none";
    }

    const rows = data.rows.map(r => [
        r.phenotype_record_id,
        r.endpoint_category || "",
        r.endpoint_name || "",
        r.effect_value || "",
        r.endpoint_unit || "",
        r.is_control,
        r.full_ptx_code ? `[${r.full_ptx_code}] ${r.chemical_name}` : "",
        r.exposure_concentration !== null
            ? `${r.exposure_concentration} ${r.exposure_concentration_unit || ""}`.trim()
            : "",
        r.sample_type || "",
        r.exposure_duration !== null
            ? `${r.exposure_duration}${r.exposure_duration_unit || ""}`.trim()
            : "",
        r.stage_exp !== null
            ? `${r.stage_exp} ${r.stage_unit || ""}`.trim()
            : "",
        r.stage_obs !== null
            ? `${r.stage_obs} ${r.stage_unit || ""}`.trim()
            : "",
        r.container_id || "",
        r.well_name || "",
        r.internal_experiment_batch_id || "",
        r.partner_id || "",
        r.experiment_date || "",
        r.biosystem_code || "",
        r.organism || "",
        r.strain || "",
        r.strain_generation || "",
        r.exposure_temperature !== null
            ? `${r.exposure_temperature}°C`.trim()
            : "",
        r.medium || "",
        r.solvent || "",
        r.solvent_proportion || "",
        r.buffer || "",
        r.buffer_concentration !== null
            ? `${r.buffer_concentration} ${r.buffer_concentration_unit || ""}`.trim()
            : "",
        r.format_exposure || "",
        r.test_vol !== null
            ? `${r.test_vol}mL`.trim()
            : "",
        r.num_org || "",
        r.aggregated_data,
        r.quality_flag || ""
    ]);

    if (exploreTable) {
        exploreTable.destroy();
        exploreTable = null;
    }

    $('#explore-table tbody').empty();

    exploreTable = $('#explore-table').DataTable({
        data: rows,
        pageLength: 25,
        lengthMenu: [10, 25, 50, 100],
        scrollX: true,
        destroy: true,
        dom: 'Bfrtip',
        buttons: [
            {
                extend: 'csvHtml5',
                text: 'Export CSV',
                title: 'precisiontox_explore_records'
            }
        ],
        columnDefs: [
            { orderable: false, targets: 0, className: "no-sort" }
        ],
        initComplete: function () {
            const api = this.api();
            const visibleHeader = $(api.table().container()).find('.dataTables_scrollHead thead tr:first-child th');

            const groupClasses = [
                "th-group-record",
                "th-group-record",
                "th-group-record",
                "th-group-record",
                "th-group-record",
                "th-group-condition",
                "th-group-condition",
                "th-group-condition",
                "th-group-condition",
                "th-group-condition",
                "th-group-condition",
                "th-group-condition",
                "th-group-condition",
                "th-group-condition",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment",
                "th-group-experiment"
            ];

            visibleHeader.each(function(index) {
                $(this).removeClass('th-group-record th-group-condition th-group-experiment');
                $(this).addClass(groupClasses[index]);
            });

            $(visibleHeader[0]).addClass('no-sort');

            applyHeaderTooltips(api);
        }
    });
}

async function refreshExplore() {
    const scrollY = window.scrollY;
    updateUrlFromSelections();
    await loadInfoPanels();
    await loadHistogram();
    await loadRanking();
    await loadDoseResponse();
    await loadTable();
    window.scrollTo({
        top: scrollY,
        behavior: "auto"
    });
}

document.getElementById("organism-select").addEventListener("change", async function() {
    exploreTableShowAll = false;
    document.getElementById("category-select").value = "";
    endpointPicker.clear(true);
    chemicalPicker.clear(true);
    await loadOptions();
    await refreshExplore();
});

document.getElementById("category-select").addEventListener("change", async function() {
    exploreTableShowAll = false;
    endpointPicker.clear(true);
    await loadOptions();
    await refreshExplore();
});

// Chemical selection is kept (where still available) so the same chemicals
// can be compared across endpoints. Debounced like the chemical picker.
let endpointChangeTimer = null;
endpointPicker.on("change", function() {
    clearTimeout(endpointChangeTimer);
    endpointChangeTimer = setTimeout(async function() {
        exploreTableShowAll = false;
        updateFocusEndpointSelect();
        await loadOptions();
        await refreshExplore();
    }, 300);
});

// Switching the focus endpoint only affects the single-endpoint panels
document.getElementById("focus-endpoint-select").addEventListener("change", async function() {
    updateUrlFromSelections();
    await loadInfoPanels();
    await loadHistogram();
    await loadRanking();
});

// Only the dose-response plots and the records table depend on the chemicals.
// Debounced so picking several chemicals in a row triggers one reload.
let chemicalChangeTimer = null;
chemicalPicker.on("change", function() {
    clearTimeout(chemicalChangeTimer);
    chemicalChangeTimer = setTimeout(async function() {
        exploreTableShowAll = false;
        const scrollY = window.scrollY;
        updateUrlFromSelections();
        await loadDoseResponse();
        await loadTable();
        window.scrollTo({ top: scrollY, behavior: "auto" });
    }, 300);
});

document.getElementById("ranking-mode-select").addEventListener("change", async function() {
    updateUrlFromSelections();
    await loadRanking();
});

document.getElementById("show-all-table-btn").addEventListener("click", async function() {
    exploreTableShowAll = true;
    await loadTable();
});

document.getElementById("dose-log-scale").addEventListener("change", async function() {
    updateUrlFromSelections();
    await loadDoseResponse();
});

document.getElementById("dose-by-batch").addEventListener("change", async function() {
    updateUrlFromSelections();
    await loadDoseResponse();
});

// Only rescales the plots already drawn; no need to refetch
document.getElementById("dose-shared-y").addEventListener("change", async function() {
    updateUrlFromSelections();
    await applySharedYRange();
});

const initialSelections = applySelectionsFromUrl();

Plotly.newPlot("histogram", [], {
    title: {
        text: "Select organism, endpoint category and endpoint",
        font: {
            size: 14
        }
    },
    xaxis: { visible: false },
    yaxis: { visible: false }
}, { responsive: true });

Plotly.newPlot("ranking-plot", [], {
    title: {
        text: "Select organism, endpoint category and endpoint",
        font: {
            size: 14
        }
    },
    xaxis: { visible: false },
    yaxis: { visible: false }
}, { responsive: true });

showDoseResponsePlaceholder(
    document.getElementById("dose-response-container"),
    "Select organism, endpoint category, and one or more endpoints and chemicals"
);

(async function initExploreFromUrl() {
    if (document.getElementById("organism-select").value) {
        await loadOptions();

        if (initialSelections.effect_type) {
            document.getElementById("category-select").value = initialSelections.effect_type;
            await loadOptions();
        }

        if (initialSelections.endpoint_names.length) {
            endpointPicker.setValue(
                initialSelections.endpoint_names.filter(name => endpointPicker.options[name]),
                true
            );
            updateFocusEndpointSelect(initialSelections.focus_endpoint);
            await loadOptions();
        }

        if (initialSelections.ptx_codes.length) {
            chemicalPicker.setValue(
                initialSelections.ptx_codes.filter(code => chemicalPicker.options[code]),
                true
            );
        }

        await refreshExplore();
    } else {
        loadInfoPanels();
    }
})();
