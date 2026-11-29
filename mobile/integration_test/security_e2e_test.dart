import 'dart:convert';
import 'dart:io';

import 'package:cookie_jar/cookie_jar.dart';
import 'package:dio/dio.dart';
import 'package:dio_cookie_manager/dio_cookie_manager.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:movil_architect/controllers/login_controller.dart';
import 'package:movil_architect/controllers/settings_controller.dart';
import 'package:movil_architect/core/network/api_client.dart';
import 'package:movil_architect/core/network/api_exception.dart';
import 'package:movil_architect/core/storage/secure_storage_service.dart';
import 'package:movil_architect/core/storage/settings_storage.dart';
import 'package:movil_architect/core/theme/theme_service.dart';
import 'package:movil_architect/models/home_project_models.dart';
import 'package:movil_architect/services/auth_service.dart';
import 'package:movil_architect/services/guest_service.dart';
import 'package:movil_architect/services/mobile_api_service.dart';

class _MemSettingsStorage implements SettingsStorage {
  _MemSettingsStorage(this.url);
  String url;
  bool dark = true;

  @override
  Future<String> getServerUrl() async => url;

  @override
  Future<void> saveServerUrl(String next) async {
    url = next;
  }

  @override
  Future<bool> isDarkModeEnabled() async => dark;

  @override
  Future<void> saveDarkMode(bool enabled) async {
    dark = enabled;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _MemSecureStorage implements SecureStorageService {
  String? token;
  String? fcmToken;
  String? pendingEmail;

  @override
  Future<String?> getToken() async => token;

  @override
  Future<void> saveToken(String value) async {
    token = value;
  }

  @override
  Future<void> clearToken() async {
    token = null;
  }

  @override
  Future<String?> getFcmToken() async => fcmToken;

  @override
  Future<void> saveFcmToken(String value) async {
    fcmToken = value;
  }

  @override
  Future<void> clearFcmToken() async {
    fcmToken = null;
  }

  @override
  Future<String?> getPendingVerificationEmail() async => pendingEmail;

  @override
  Future<void> savePendingVerificationEmail(String email) async {
    pendingEmail = email;
  }

  @override
  Future<void> clearPendingVerificationEmail() async {
    pendingEmail = null;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeThemeService extends ChangeNotifier implements ThemeService {
  @override
  bool get isDarkMode => true;

  @override
  ThemeMode get themeMode => ThemeMode.dark;

  @override
  Future<void> init(SettingsStorage settingsStorage) async {}

  @override
  Future<void> setDarkMode(bool enabled) async {}
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  group('ARCHITECT-AI Android Security E2E Integration Tests', () {
    late HttpServer server;
    late String baseUrl;
    late _MemSettingsStorage settingsStorage;
    late _MemSecureStorage secureStorage;
    late ApiClient apiClient;
    late AuthService authService;
    late MobileApiService mobileApiService;
    late GuestService guestService;
    late CookieJar cookieJar;
    String? lastProbeAuthHeader;
    String? lastProbeCookieHeader;
    int guestAskCalls = 0;

    setUpAll(() async {
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      baseUrl = 'http://127.0.0.1:${server.port}';
      server.listen((request) async {
        final path = request.uri.path;
        final bodyStr = await utf8.decoder.bind(request).join();
        final body = bodyStr.isNotEmpty ? jsonDecode(bodyStr) : <String, dynamic>{};

        Future<void> sendJson(int status, Object payload, {Map<String, String>? headers}) async {
          request.response.statusCode = status;
          request.response.headers.contentType = ContentType.json;
          headers?.forEach((k, v) => request.response.headers.set(k, v));
          request.response.write(jsonEncode(payload));
          await request.response.close();
        }

        if (path == '/api/health') {
          lastProbeAuthHeader = request.headers.value('authorization');
          lastProbeCookieHeader = request.headers.value('cookie');
          await sendJson(200, {'ok': true, 'service': 'test', 'version': '2.0'});
          return;
        }
        if (path == '/api/auth/login') {
          if (body['email'] == 'rate@example.com') {
            await sendJson(
              429,
              {'detail': {'code': 'rate_limited', 'message': 'Demasiados intentos', 'retry_after': 30}},
              headers: {'Retry-After': '30'},
            );
            return;
          }
          await sendJson(200, {
            'access_token': 'e2e-jwt-token',
            'token_type': 'bearer',
            'user': {'id': 1, 'email': body['email'], 'full_name': 'E2E User', 'role': 'user'},
          });
          return;
        }
        if (path == '/api/auth/register') {
          await sendJson(200, {
            'access_token': '',
            'requires_verification': true,
            'user': {'id': 2, 'email': body['email'], 'full_name': body['full_name'], 'role': 'user', 'email_verified': false},
          });
          return;
        }
        if (path == '/api/auth/update-unverified-email') {
          if (body['password'] == null || (body['password'] as String).isEmpty) {
            await sendJson(422, {'detail': 'password required'});
            return;
          }
          await sendJson(200, {'ok': true, 'email': body['new_email'], 'expires_in_seconds': 300, 'cooldown_seconds': 60});
          return;
        }
        if (path == '/api/guest/status') {
          await sendJson(200, {
            'guest': true,
            'analyses_remaining': 1,
            'asks_remaining': guestAskCalls == 0 ? 1 : 0,
            'trial_available': guestAskCalls == 0,
            'trial_exhausted': guestAskCalls > 0,
          });
          return;
        }
        if (path == '/api/guest/ask') {
          guestAskCalls++;
          if (guestAskCalls > 1) {
            await sendJson(402, {'detail': {'code': 'trial_exhausted', 'message': 'Tu prueba gratuita terminó.'}});
            return;
          }
          await sendJson(200, {'answer': 'Respuesta prueba', 'guest_trial': {'asks_remaining': 0, 'trial_exhausted': true}});
          return;
        }
        if (path == '/api/home-projects/p1/rename') {
          await sendJson(403, {'detail': 'No tienes permisos para renombrar'});
          return;
        }
        if (path == '/api/auth/me') {
          await sendJson(401, {'detail': 'Sesión expirada'});
          return;
        }
        await sendJson(404, {'detail': 'Not Found'});
      });
    });

    tearDownAll(() async {
      await server.close(force: true);
    });

    setUp(() async {
      settingsStorage = _MemSettingsStorage(baseUrl);
      secureStorage = _MemSecureStorage();
      apiClient = ApiClient(settingsStorage: settingsStorage, secureStorage: secureStorage);
      cookieJar = CookieJar();
      apiClient.dio.interceptors.insert(0, CookieManager(cookieJar));
      apiClient.attachCookieJar(cookieJar);
      await apiClient.refreshBaseUrl();
      authService = AuthService(apiClient: apiClient, secureStorage: secureStorage);
      mobileApiService = MobileApiService(apiClient: apiClient);
      guestService = GuestService(apiClient: apiClient);
      guestAskCalls = 0;
    });

    testWidgets('LoginController starts with empty credentials (P0 AUTH-005)', (tester) async {
      final loginCtrl = LoginController(authService: authService);
      expect(loginCtrl.emailController.text, isEmpty);
      expect(loginCtrl.passwordController.text, isEmpty);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                TextField(controller: loginCtrl.emailController),
                TextField(controller: loginCtrl.passwordController),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byType(TextField), findsNWidgets(2));
      loginCtrl.dispose();
    });

    test('Login, logout, register, update-unverified-email and 429 handling', () async {
      final auth = await authService.login(email: 'user@example.com', password: 'Password123!');
      expect(auth.accessToken, 'e2e-jwt-token');
      expect(await authService.hasToken(), isTrue);

      await authService.logout();
      expect(await authService.hasToken(), isFalse);

      final reg = await authService.register(email: 'new@example.com', password: 'Password123!', fullName: 'New');
      expect(reg.requiresVerification, isTrue);

      final updated = await authService.updateUnverifiedEmail(
        currentEmail: 'new@example.com',
        newEmail: 'fixed@example.com',
        password: 'Password123!',
      );
      expect(updated, 'fixed@example.com');

      await expectLater(
        () => authService.login(email: 'rate@example.com', password: 'x'),
        throwsA(isA<ApiException>().having((e) => e.statusCode, 'statusCode', 429).having((e) => e.isRateLimited, 'isRateLimited', isTrue)),
      );
    });

    test('Guest quota exhaustion (402), 403 viewer rename, and 401 handling', () async {
      final status = await guestService.status();
      expect(status.asksRemaining, 1);

      final ask1 = await guestService.ask('Pregunta de prueba');
      expect(ask1.text, 'Respuesta prueba');

      await expectLater(
        () => guestService.ask('Segunda pregunta'),
        throwsA(isA<ApiException>().having((e) => e.statusCode, 'statusCode', 402).having((e) => e.isPlanLimit, 'isPlanLimit', isTrue)),
      );

      final perms = HomeProjectPermissions.fromJson({'can_view': true, 'can_edit': false, 'can_rename_project': false});
      expect(perms.canRenameProject, isFalse);

      await expectLater(
        () => apiClient.dio.patch<dynamic>('/api/home-projects/p1/rename', data: {'name': 'X'}),
        throwsA(isA<DioException>().having((e) => e.response?.statusCode, 'statusCode', 403)),
      );

      await expectLater(
        () => mobileApiService.me(),
        throwsA(isA<ApiException>().having((e) => e.statusCode, 'statusCode', 401)),
      );
    });

    test('Server change in SettingsController does not leak JWT/cookies (P0 CFG-003)', () async {
      await secureStorage.saveToken('active-jwt-should-not-leak');
      await cookieJar.saveFromResponse(Uri.parse(baseUrl), [Cookie('plano_guest_id', 'g1')]);

      final settingsCtrl = SettingsController(
        settingsStorage: settingsStorage,
        apiClient: apiClient,
        mobileApiService: mobileApiService,
        themeService: _FakeThemeService(),
      );
      settingsCtrl.urlController.text = baseUrl;
      await settingsCtrl.testConnection();
      expect(lastProbeAuthHeader, isNull);
      expect(lastProbeCookieHeader, isNull);
      expect(await secureStorage.getToken(), 'active-jwt-should-not-leak');

      // Changing to a different origin clears token and cookies
      await apiClient.setBaseUrl('http://localhost:${server.port}');
      expect(await secureStorage.getToken(), isNull);
      expect(await cookieJar.loadForRequest(Uri.parse(baseUrl)), isEmpty);
      settingsCtrl.dispose();
    });
  });
}
