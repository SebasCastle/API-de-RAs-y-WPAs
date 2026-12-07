// ================================================================
// SCRIPT: ObtenerRas_Web_Worker.js
// ================================================================

var host = new ActiveXObject("BZWhll.WhllObj");
var fs = new ActiveXObject("Scripting.FileSystemObject");
var shell = new ActiveXObject("WScript.Shell");

// ================================================================
// CONFIGURACION Y GLOBALES (Basado en Script_Bluezone_a_Web)
// ================================================================
var USERPROFILE = shell.ExpandEnvironmentStrings("%USERPROFILE%");
var SCRIPTS_DIR = USERPROFILE + "\\OneDrive\\Documentos\\BlueZone\\Scripts"; // Ajustar si es necesario
var CONFIG_PATH = SCRIPTS_DIR + "\\config.env";
var LOG_DIR = SCRIPTS_DIR + "\\logs";
var WORKER_ID = shell.ExpandEnvironmentStrings("%COMPUTERNAME%");
var API_BASE_URL = "";
var API_SYNC_URL = "";
var currentJobId = "";

var USER = "";
var PASSWORD = "";
var estaciones = ["TLC", "QRO", "QU3", "QU4", "SLP", "L9U", "AV1SP", "AVTL3"];

var ESPERA_CORTA = 1;
var ESPERA_MEDIA = 2;
var ESPERA_LARGA = 3;

var datosParaEnviar = [];
var procesoStatus = "success";
var procesoMensaje = "";
var totalCorrectos = 0;
var totalErrores = 0;
var totalIgnorados = 0; // Para los que no coinciden en STA

// ================================================================
// LOGGER Y HTTP
// ================================================================
var FileLogger = {
    // ... (Mantén la misma implementación de FileLogger de Script_Bluezone_a_Web) ...
    info: function(msg) { /* ... */ },
    error: function(msg) { /* ... */ },
    success: function(msg) { /* ... */ }
};

function solicitarHttp(metodo, url, cuerpo) {
    // ... (Mantén la misma implementación de solicitarHttp) ...
}

// ================================================================
// MAIN Y FLUJO OBTENERRAS
// ================================================================
function main() {
    // 1. Inicializar Logger y Red
    FileLogger.init();
    FileLogger.info("Iniciando ObtenerRas via Web Worker");

    // 2. Tomar Job del servidor (Se asume que el servidor envía fechaInicio y fechaFin)
    var job = tomarSiguienteJob();
    if (!job) return finalizarConError("No hay jobs disponibles.");

    // 3. Conectar e Iniciar Sesión
    if (!conectarTerminal() || !getCredentialsFromConfigFile() || !login()) {
        return finalizarConError("Fallo de conexión o login.");
    }

    var listaFechas = GenerarRangoFechas(job.fechaInicio, job.fechaFin);
    FileLogger.info("Procesando " + listaFechas.length + " fechas.");

    // 4. Ciclo Principal
    for (var i = 0; i < listaFechas.length; i++) {
        var fechaProceso = listaFechas[i];
        FileLogger.info("Procesando fecha: " + fechaProceso);

        // Ir a pantalla 404
        host.SendKey("404"); host.SendKey("@E"); host.Wait(ESPERA_CORTA);
        
        // Ejecutar Proceso 1: Recolectar RAs en memoria (en lugar de archivo temp)
        var rasRecolectados = EjecutarProceso1(fechaProceso);
        FileLogger.info("RAs recolectados en 404: " + rasRecolectados.length);

        // Salir al menú y entrar a 806 o 203
        var diff = DiferenciaDiasConHoy(fechaProceso);
        var menuCode = diff > 1 ? "806" : "203";
        host.SendKey("<PF12>"); host.Wait(ESPERA_CORTA);
        host.SendKey(menuCode); host.SendKey("@E"); host.Wait(ESPERA_CORTA);

        // Ejecutar Proceso 2: Validar STA y extraer montos
        EjecutarProceso2(rasRecolectados, menuCode);

        if (i < listaFechas.length - 1) {
            host.SendKey("<PF12>"); host.Wait(ESPERA_CORTA);
        }
    }

    // 5. Enviar Resultados
    enviarDatos("Proceso completado", "success");
    terminarSesion();
}

// ================================================================
// PROCESOS ESPECÍFICOS CON VALIDACIONES NUEVAS
// ================================================================

function EjecutarProceso2(ras, menuCode) {
    for (var i = 0; i < ras.length; i++) {
        var raObj = ras[i];
        var resultado = ProcesarRA_Web(raObj.ra, menuCode);

        if (resultado.estado === "OK") {
            totalCorrectos++;
            datosParaEnviar.push({ ra: raObj.ra, fecha: raObj.fechaAlta, total: resultado.monto, status: "OK", error: "" });
        } else if (resultado.estado === "SKIP") {
            totalIgnorados++;
            FileLogger.info("RA " + raObj.ra + " ignorado (STA no coincide).");
        } else {
            totalErrores++;
            datosParaEnviar.push({ ra: raObj.ra, fecha: raObj.fechaAlta, total: "0.00", status: "ERR", error: resultado.mensajeError });
            FileLogger.error("Error en RA " + raObj.ra + ": " + resultado.mensajeError);
        }
    }
}

function ProcesarRA_Web(ra, menuCode) {
    host.SendKey(ra); host.SendKey("@E"); host.Wait(ESPERA_LARGA);

    // 1. Validar errores en pantalla (Línea 24)
    var errorPantalla = LeerMensajeErrorFila24();
    if (errorPantalla !== "") {
        host.SendKey("<PF12>"); host.Wait(ESPERA_CORTA);
        host.SendKey(menuCode); host.SendKey("@E"); host.Wait(ESPERA_CORTA);
        return { estado: "ERR", monto: "0.00", mensajeError: errorPantalla };
    }

    // 2. Validar STA (Estación)
    var staPantalla = BuscarValorEtiqueta("STA ");
    if (!EsEstacionValida(staPantalla)) {
        host.SendKey("<PF12>"); host.Wait(ESPERA_CORTA);
        host.SendKey(menuCode); host.SendKey("@E"); host.Wait(ESPERA_CORTA);
        return { estado: "SKIP", monto: "0.00", mensajeError: "STA Inválida: " + staPantalla };
    }

    // 3. Buscar NET CHARGES (Paginación)
    var precio = BuscarNetCharges();
    if (precio !== "NO_FOUND") return { estado: "OK", monto: precio, mensajeError: "" };

    host.SendKey("<PA1>"); host.Wait(ESPERA_MEDIA);
    precio = BuscarNetCharges();
    if (precio !== "NO_FOUND") return { estado: "OK", monto: precio, mensajeError: "" };

    host.SendKey("<PA1>"); host.Wait(ESPERA_MEDIA);
    precio = BuscarNetCharges();
    if (precio !== "NO_FOUND") return { estado: "OK", monto: precio, mensajeError: "" };

    // Salir si no se encuentra
    host.SendKey("<PF12>"); host.Wait(ESPERA_CORTA);
    host.SendKey(menuCode); host.SendKey("@E"); host.Wait(ESPERA_CORTA);
    
    return { estado: "ERR", monto: "0.00", mensajeError: "NET CHARGES no encontrado" };
}

// ================================================================
// FUNCIONES DE APOYO PARA VALIDACIÓN Y EXTRACCIÓN
// ================================================================

function EsEstacionValida(staBuscada) {
    var staLimpia = staBuscada.replace(/^\s+|\s+$/g, "");
    for (var i = 0; i < estaciones.length; i++) {
        if (staLimpia === estaciones[i]) return true;
    }
    return false;
}

function BuscarValorEtiqueta(etiqueta) {
    var buf = new Object();
    var bufValor = new Object();
    for (var fila = 1; fila <= 24; fila++) {
        host.ReadScreen(buf, 80, fila, 1);
        var pos = buf.Str.indexOf(etiqueta);
        if (pos > -1) {
            host.ReadScreen(bufValor, 5, fila, pos + etiqueta.length);
            return bufValor.Str.replace(/^\s+|\s+$/g, "");
        }
    }
    return "";
}

function LeerMensajeErrorFila24() {
    var buf = new Object();
    host.ReadScreen(buf, 80, 24, 1);
    var mensaje = buf.Str.replace(/^\s+|\s+$/g, "");
    
    // Identificadores de que la línea 24 es realmente un error y no solo un texto normal
    if (mensaje.indexOf("ERROR") > -1 || mensaje.indexOf("INVALID") > -1 || mensaje.indexOf("NOT FOUND") > -1) {
        return mensaje;
    }
    return ""; // No hay error evidente
}

main();