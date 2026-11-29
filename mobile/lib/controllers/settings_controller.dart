import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:movil_architect/core/app_services.dart';
import 'package:movil_architect/core/config/app_config.dart';
import 'package:movil_architect/core/network/api_exception.dart';
import 'package:movil_architect/core/network/api_client.dart';
import 'package:movil_architect/core/storage/settings_storage.dart';
import 'package:movil_architect/core/theme/theme_service.dart';
import 'package:movil_architect/services/mobile_api_service.dart';

class SettingsController extends ChangeNotifier {
  SettingsController({
    SettingsStorage? settingsStorage,
    ApiClient? apiClient,
    MobileApiService? mobileApiService,
    ThemeService? themeService,
  })  : _settingsStorage =
            settingsStorage ?? AppServices.instance.settingsStorage,
        _apiClient = apiClient ?? AppServices.instance.apiClient,
        _mobileApiService =
            mobileApiService ?? AppServices.instance.mobileApiService,
        _themeService = themeService ?? AppServices.instance.themeService;

  final SettingsStorage _settingsStorage;
  final ApiClient _apiClient;
  final MobileApiService _mobileApiService;
  final ThemeService _themeService;

  final TextEditingController urlController = TextEditingController();

  bool _isLoading = false;
  bool _isTesting = false;
  String? _errorMessage;
  String? _successMessage;
  bool _disposed = false;

  bool get isLoading => _isLoading;
  bool get isTesting => _isTesting;
  bool get isDarkMode => _themeService.isDarkMode;
  String? get errorMessage => _errorMessage;
  String? get successMessage => _successMessage;

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  Future<void> load() async {
    if (_disposed) return;
    final url = await _settingsStorage.getServerUrl();
    if (_disposed) return;
    urlController.text = url;
    _notify();
  }

  Future<void> setDarkMode(bool enabled) async {
    if (_disposed) return;
    await _themeService.setDarkMode(enabled);
    _notify();
  }

  String? _validateServerUrl(String url) {
    final uri = Uri.tryParse(url);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) {
      return 'Ingresa una URL válida.';
    }
    final scheme = uri.scheme.toLowerCase();
    if (kReleaseMode && scheme != 'https') {
      return 'En producción solo se permiten servidores HTTPS.';
    }
    if (scheme != 'http' && scheme != 'https') {
      return 'Solo se permiten URLs HTTP o HTTPS.';
    }
    return null;
  }

  Future<bool> save() async {
    if (_disposed) return false;
    final raw = urlController.text.trim();
    if (raw.isEmpty) {
      _errorMessage = 'Ingresa una URL válida.';
      _notify();
      return false;
    }

    final normalized = AppConfig.resolveForPlatform(raw);
    final urlError = _validateServerUrl(normalized);
    if (urlError != null) {
      _errorMessage = urlError;
      _notify();
      return false;
    }

    _isLoading = true;
    _errorMessage = null;
    _successMessage = null;
    _notify();

    try {
      final health = await _mobileApiService.probeHealth(normalized);
      if (!health.ok) {
        _errorMessage = 'La URL respondió pero el servicio no está listo.';
        return false;
      }
      await _apiClient.setBaseUrl(normalized);
      if (!_disposed) {
        urlController.text = normalized;
      }
      _successMessage = 'Servidor configurado correctamente.';
      return !_disposed;
    } on ApiException catch (error) {
      _errorMessage = error.message;
      return false;
    } catch (_) {
      _errorMessage = 'No se pudo conectar con esa URL.';
      return false;
    } finally {
      _isLoading = false;
      _notify();
    }
  }

  Future<void> testConnection() async {
    if (_disposed) return;
    final raw = urlController.text.trim();
    if (raw.isEmpty) {
      _errorMessage = 'Ingresa una URL válida.';
      _notify();
      return;
    }

    final resolved = AppConfig.resolveForPlatform(raw);
    final urlError = _validateServerUrl(resolved);
    if (urlError != null) {
      _errorMessage = urlError;
      _notify();
      return;
    }

    _isTesting = true;
    _errorMessage = null;
    _successMessage = null;
    _notify();

    try {
      final health = await _mobileApiService.probeHealth(resolved);
      _successMessage = health.ok
          ? (health.version.isNotEmpty
              ? 'Conexión exitosa (${health.version})'
              : 'Conexión exitosa')
          : null;
      if (!health.ok) {
        _errorMessage = 'El servidor no está listo.';
      }
    } on ApiException catch (error) {
      _errorMessage = error.message;
    } catch (_) {
      _errorMessage = 'No se pudo conectar al servidor.';
    } finally {
      _isTesting = false;
      _notify();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    urlController.dispose();
    super.dispose();
  }
}
