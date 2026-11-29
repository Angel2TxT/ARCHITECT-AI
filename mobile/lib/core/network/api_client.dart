import 'package:cookie_jar/cookie_jar.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:movil_architect/core/storage/secure_storage_service.dart';
import 'package:movil_architect/core/storage/settings_storage.dart';

class ApiClient {
  ApiClient({
    required SettingsStorage settingsStorage,
    required SecureStorageService secureStorage,
    Dio? dio,
  })  : _settingsStorage = settingsStorage,
        _secureStorage = secureStorage,
        _dio = dio ?? Dio() {
    _dio.options
      ..connectTimeout = const Duration(seconds: 20)
      ..receiveTimeout = const Duration(minutes: 3)
      ..sendTimeout = const Duration(minutes: 3)
      ..followRedirects = false
      ..maxRedirects = 0
      ..headers = {
        'Accept': 'application/json',
        // Evita el interstitial HTML de ngrok free en clientes no-browser.
        'ngrok-skip-browser-warning': 'true',
      };

    _dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          final targetUrl = options.uri.toString();
          final baseUrl = _dio.options.baseUrl;
          if (baseUrl.isNotEmpty && isSameOrigin(baseUrl, targetUrl)) {
            final token = await _secureStorage.getToken();
            if (token != null && token.isNotEmpty) {
              options.headers['Authorization'] = 'Bearer $token';
            }
          } else {
            options.headers.remove('Authorization');
          }
          // Reafirmar en cada request (por si se limpia el header).
          options.headers['ngrok-skip-browser-warning'] ??= 'true';
          handler.next(options);
        },
        onError: (error, handler) async {
          if (error.response?.statusCode == 401 &&
              !_isAuthCredentialRequest(error.requestOptions)) {
            await _secureStorage.clearToken();
            onUnauthorized?.call();
          }
          handler.next(error);
        },
      ),
    );

    if (kDebugMode) {
      _dio.interceptors.add(
        LogInterceptor(
          request: true,
          requestHeader: false,
          requestBody: false,
          responseHeader: false,
          responseBody: false,
          error: true,
          logPrint: (object) => debugPrint(object.toString()),
        ),
      );
    }
  }

  final SettingsStorage _settingsStorage;
  final SecureStorageService _secureStorage;
  final Dio _dio;
  CookieJar? _cookieJar;

  VoidCallback? onUnauthorized;
  Future<void> Function()? onServerOriginChanged;

  Dio get dio => _dio;

  void attachCookieJar(CookieJar cookieJar) {
    _cookieJar = cookieJar;
  }

  static String originOf(String url) {
    final uri = Uri.tryParse(url.trim());
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) return '';
    final port = uri.hasPort
        ? uri.port
        : (uri.scheme.toLowerCase() == 'https' ? 443 : 80);
    return '${uri.scheme.toLowerCase()}://${uri.host.toLowerCase()}:$port';
  }

  static bool isSameOrigin(String baseUrl, String targetUrl) {
    final baseOrigin = originOf(baseUrl);
    final targetOrigin = originOf(targetUrl);
    return baseOrigin.isNotEmpty && baseOrigin == targetOrigin;
  }

  /// Ejecuta un GET sin credenciales, sin cookies y sin redirecciones.
  Future<Response<dynamic>> probeUnauthenticatedGet(
    String baseUrl,
    String path,
  ) async {
    final probeDio = Dio(
      BaseOptions(
        baseUrl: baseUrl,
        connectTimeout: const Duration(seconds: 15),
        receiveTimeout: const Duration(seconds: 15),
        followRedirects: false,
        maxRedirects: 0,
        headers: const {
          'Accept': 'application/json',
          'ngrok-skip-browser-warning': 'true',
        },
      ),
    );
    try {
      return await probeDio.get<dynamic>(path);
    } finally {
      probeDio.close();
    }
  }

  Future<void> clearSessionForOriginChange() async {
    await _secureStorage.clearToken();
    await _secureStorage.clearFcmToken();
    await _cookieJar?.deleteAll();
    if (onServerOriginChanged != null) {
      await onServerOriginChanged!.call();
    }
  }

  static bool _isAuthCredentialRequest(RequestOptions options) {
    final path = options.path;
    final method = options.method.toUpperCase();
    if (path.contains('/login') ||
        path.contains('/register') ||
        path.contains('/forgot-password') ||
        path.contains('/reset-password') ||
        path.contains('/auth/google') ||
        path.contains('/auth/me/password')) {
      return true;
    }
    if (method == 'DELETE' && path.contains('/auth/me')) return true;
    return false;
  }

  Future<void> refreshBaseUrl() async {
    final url = await _settingsStorage.getServerUrl();
    _dio.options.baseUrl = url;
  }

  Future<void> setBaseUrl(String url) async {
    final previousBase = _dio.options.baseUrl;
    final previousOrigin = originOf(previousBase);
    final nextOrigin = originOf(url);
    if (previousOrigin.isNotEmpty &&
        nextOrigin.isNotEmpty &&
        previousOrigin != nextOrigin) {
      await clearSessionForOriginChange();
    }
    await _settingsStorage.saveServerUrl(url);
    _dio.options.baseUrl = url;
  }
}
