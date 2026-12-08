
function getThemeMode() {
    return ztools.dbStorage.getItem('theme') || "auto";
}


function getCustomThemeMode() {
    return ztools.dbStorage.getItem('custome_theme') || "#1677FF";
}

function setCustomThemeMode(theme) {
    return ztools.dbStorage.setItem('custome_theme', theme)
}

function getRealThemeMode() {
    if ("auto" === getThemeMode()) {
        return ztools.isDarkColors() ? "dark" : "light"
    }
    return getThemeMode()
}

function renderThemeMode() {
    let theme = getThemeMode()
    if (theme === "auto") {
        if (ztools.isDarkColors()) {
            document.body.setAttribute('arco-theme', 'dark')
        } else {
            document.body.removeAttribute('arco-theme')
        }
    } else if (theme === "dark") {
        document.body.setAttribute('arco-theme', 'dark')
    } else {
        document.body.removeAttribute('arco-theme')
    }
}

function setThemeMode(theme) {
    ztools.dbStorage.setItem('theme', theme)
    renderThemeMode()
}


export {
    renderThemeMode,
    setThemeMode,
    getThemeMode,
    getRealThemeMode,
    getCustomThemeMode,
    setCustomThemeMode,
}
