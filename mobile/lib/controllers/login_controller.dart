import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';
import 'package:movil_architect/core/app_services.dart';
import 'package:movil_architect/core/network/api_exception.dart';
import 'package:movil_architect/models/user_credentials.dart';
import 'package:movil_architect/services/auth_service.dart';
import 'package:url_launcher/url_launcher.dart';

class LoginController extends ChangeNotifier {
  LoginController({AuthService? authService})
    : _authService = authService ?? AppServices.instance.authService;

  final AuthService _authService;

  final TextEditingController emailController = TextEditingController();
  final TextEditingController passwordController = TextEditingController();

  bool _obscurePassword = true;
  bool _isLoading = false;
  bool _googleEnabled = false;
  bool _requiresVerification = false;
  String? _errorMessage;
  bool _disposed = false;

  bool get obscurePassword => _obscurePassword;
  bool get isLoading => _isLoading;
  bool get googleEnabled => _googleEnabled;
  bool get requiresVerification => _requiresVerification;
  String? get errorMessage => _errorMessage;

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  Future<void> loadGoogleAvailability() async {
    try {
      await AppServices.instance.apiClient.refreshBaseUrl();
      _googleEnabled = await _authService.isGoogleEnabled();
    } catch (_) {
      _googleEnabled = false;
    }
    _notify();
  }

  void toggleObscurePassword() {
    _obscurePassword = !_obscurePassword;
    _notify();
  }

  UserCredentials get credentials => UserCredentials(
    email: emailController.text,
    password: passwordController.text,
  );

  Future<bool> login() async {
    final user = credentials;

    if (!user.isValid) {
      _errorMessage = 'Ingresa correo y contraseña.';
      _notify();
      return false;
    }

    _isLoading = true;
    _requiresVerification = false;
    _errorMessage = null;
    _notify();

    try {
      await AppServices.instance.apiClient.refreshBaseUrl();
      await _authService.login(email: user.email, password: user.password);
      return !_disposed;
    } on ApiException catch (error) {
      if (error.code == 'EMAIL_NOT_VERIFIED') {
        _requiresVerification = true;
        await _authService.savePendingVerificationEmail(user.email);
      }
      _errorMessage = error.message;
      return false;
    } catch (_) {
      _errorMessage = 'No se pudo iniciar sesión. Intenta de nuevo.';
      return false;
    } finally {
      _isLoading = false;
      _notify();
    }
  }

  Future<bool> signInWithGoogle() async {
    _isLoading = true;
    _errorMessage = null;
    _notify();
    StreamSubscription<Uri>? sub;
    try {
      await AppServices.instance.apiClient.refreshBaseUrl();
      final authUrl = Uri.parse(_authService.googleAuthUrl(mobile: true));
      final completer = Completer<Uri>();
      final appLinks = AppLinks();

      sub = appLinks.uriLinkStream.listen((uri) {
        if (uri.scheme == 'architect' &&
            uri.host == 'auth' &&
            !completer.isCompleted) {
          completer.complete(uri);
        }
      });

      final launched = await launchUrl(
        authUrl,
        mode: LaunchMode.inAppBrowserView,
      );
      if (!launched) {
        _errorMessage = 'No se pudo abrir el navegador para iniciar con Google.';
        return false;
      }

      final callbackUri = await completer.future.timeout(
        const Duration(minutes: 3),
        onTimeout: () => throw TimeoutException('Tiempo de espera agotado'),
      );

      final oauthError = callbackUri.queryParameters['oauth_error'];
      if (oauthError != null && oauthError.isNotEmpty) {
        _errorMessage = oauthError;
        return false;
      }
      final accessToken = callbackUri.queryParameters['access_token'];
      if (accessToken == null || accessToken.isEmpty) {
        _errorMessage = 'No se recibió el token de acceso de Google.';
        return false;
      }

      return await completeGoogle(accessToken);
    } on TimeoutException {
      _errorMessage = 'Se agotó el tiempo para iniciar sesión con Google.';
      return false;
    } on ApiException catch (error) {
      _errorMessage = error.message;
      return false;
    } catch (error) {
      debugPrint('Google OAuth error: $error');
      _errorMessage = 'No se pudo iniciar sesión con Google.';
      return false;
    } finally {
      await sub?.cancel();
      _isLoading = false;
      _notify();
    }
  }

  Future<bool> completeGoogle(String accessToken) async {
    _isLoading = true;
    _errorMessage = null;
    _notify();
    try {
      await _authService.completeOAuth(accessToken);
      final me = await AppServices.instance.mobileApiService.me();
      _authService.updateSession(user: me.user, subscription: me.subscription);
      return !_disposed;
    } on ApiException catch (error) {
      await _authService.clearToken();
      _errorMessage = error.message;
      return false;
    } catch (_) {
      await _authService.clearToken();
      _errorMessage = 'No se pudo completar el acceso con Google.';
      return false;
    } finally {
      _isLoading = false;
      _notify();
    }
  }

  void clearError() {
    if (_errorMessage == null) return;
    _errorMessage = null;
    _notify();
  }

  @override
  void dispose() {
    _disposed = true;
    emailController.dispose();
    passwordController.dispose();
    super.dispose();
  }
}
