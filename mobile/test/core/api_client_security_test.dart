import 'dart:io';

import 'package:cookie_jar/cookie_jar.dart';
import 'package:dio_cookie_manager/dio_cookie_manager.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:movil_architect/controllers/login_controller.dart';
import 'package:movil_architect/core/network/api_client.dart';
import 'package:movil_architect/core/storage/secure_storage_service.dart';
import 'package:movil_architect/core/storage/settings_storage.dart';
import 'package:movil_architect/models/auth_models.dart';
import 'package:movil_architect/services/auth_service.dart';

class _InMemorySettingsStorage implements SettingsStorage {
  String _url = 'http://127.0.0.1:8000';

  @override
  Future<String> getServerUrl() async => _url;

  @override
  Future<void> saveServerUrl(String url) async {
    _url = url;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _InMemorySecureStorage implements SecureStorageService {
  String? token = 'jwt-secret-session-token';
  String? fcmToken = 'fcm-device-token';
  int clearTokenCalls = 0;
  int clearFcmCalls = 0;

  @override
  Future<String?> getToken() async => token;

  @override
  Future<void> saveToken(String value) async {
    token = value;
  }

  @override
  Future<void> clearToken() async {
    clearTokenCalls++;
    token = null;
  }

  @override
  Future<String?> getFcmToken() async => fcmToken;

  @override
  Future<void> clearFcmToken() async {
    clearFcmCalls++;
    fcmToken = null;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _NoopAuthService extends AuthService {
  _NoopAuthService({
    required super.apiClient,
    required super.secureStorage,
  });

  @override
  UserModel? get currentUser => null;
}

void main() {
  group('P0 Security Regressions (Mobile)', () {
    test('AUTH-005: LoginController starts with empty credentials', () {
      final storage = _InMemorySettingsStorage();
      final secure = _InMemorySecureStorage();
      final api = ApiClient(settingsStorage: storage, secureStorage: secure);
      final auth = _NoopAuthService(apiClient: api, secureStorage: secure);

      final controller = LoginController(authService: auth);
      expect(controller.emailController.text, isEmpty);
      expect(controller.passwordController.text, isEmpty);
      controller.dispose();
    });

    test('CFG-003: probeUnauthenticatedGet never sends Authorization or Cookie headers', () async {
      final capturedHeaders = <String, String?>{};
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(server.close);

      server.listen((request) async {
        capturedHeaders['authorization'] = request.headers.value('authorization');
        capturedHeaders['cookie'] = request.headers.value('cookie');
        request.response
          ..statusCode = 200
          ..headers.contentType = ContentType.json
          ..write('{"ok": true, "service": "test", "version": "1.0"}');
        await request.response.close();
      });

      final storage = _InMemorySettingsStorage();
      final secure = _InMemorySecureStorage();
      final api = ApiClient(settingsStorage: storage, secureStorage: secure);
      final cookieJar = CookieJar();
      await cookieJar.saveFromResponse(
        Uri.parse('http://127.0.0.1:${server.port}'),
        [Cookie('plano_guest_id', 'guest-cookie-value')],
      );
      api.dio.interceptors.insert(0, CookieManager(cookieJar));
      api.attachCookieJar(cookieJar);

      final response = await api.probeUnauthenticatedGet(
        'http://127.0.0.1:${server.port}',
        '/api/health',
      );

      expect(response.statusCode, 200);
      expect(capturedHeaders['authorization'], isNull);
      expect(capturedHeaders['cookie'], isNull);
    });

    test('CFG-003: ApiClient strips Authorization for cross-origin absolute URLs', () async {
      final capturedAuth = <String?>[];
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(server.close);

      server.listen((request) async {
        capturedAuth.add(request.headers.value('authorization'));
        request.response
          ..statusCode = 200
          ..headers.contentType = ContentType.json
          ..write('{"ok": true}');
        await request.response.close();
      });

      final storage = _InMemorySettingsStorage();
      final secure = _InMemorySecureStorage();
      final api = ApiClient(settingsStorage: storage, secureStorage: secure);
      api.dio.options.baseUrl = 'https://trusted.architect.example';

      await api.dio.get<dynamic>('http://127.0.0.1:${server.port}/api/health');
      expect(capturedAuth.single, isNull);
    });

    test('CFG-003: setBaseUrl clears JWT, FCM token and cookies when origin changes', () async {
      final storage = _InMemorySettingsStorage();
      final secure = _InMemorySecureStorage();
      final api = ApiClient(settingsStorage: storage, secureStorage: secure);
      final cookieJar = CookieJar();
      await cookieJar.saveFromResponse(
        Uri.parse('https://server-a.example'),
        [Cookie('plano_guest_id', 'guest-123')],
      );
      api.attachCookieJar(cookieJar);
      api.dio.options.baseUrl = 'https://server-a.example';

      // Same origin keeps session
      await api.setBaseUrl('https://server-a.example/');
      expect(secure.token, 'jwt-secret-session-token');
      expect(secure.clearTokenCalls, 0);

      // Different origin clears session and cookies
      await api.setBaseUrl('https://server-b.example');
      expect(secure.token, isNull);
      expect(secure.fcmToken, isNull);
      expect(secure.clearTokenCalls, 1);
      expect(secure.clearFcmCalls, 1);
      final remainingCookies = await cookieJar.loadForRequest(
        Uri.parse('https://server-a.example'),
      );
      expect(remainingCookies, isEmpty);
    });
  });
}
