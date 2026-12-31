import { TextInput, View } from 'react-native';

import type { ServerCredentials } from '@/api/serverCredentials';
import { isHovered } from '@/components/hover';
import { Tappable } from '@/components/press';
import { Txt } from '@/components/Txt';
import { fontFamily } from '@/theme/fonts';
import { useTheme } from '@/theme/useTheme';

export function ServerConnectionFields({ url, onUrlChange, credentials, onCredentialsChange, disabled }: {
  url: string;
  onUrlChange: (url: string) => void;
  credentials: ServerCredentials;
  onCredentialsChange: (credentials: ServerCredentials) => void;
  disabled: boolean;
}) {
  const t = useTheme();
  const tokenMode = typeof credentials === 'string';
  const inputStyle = {
    height: 54,
    borderRadius: 15,
    backgroundColor: t.surface,
    borderWidth: 1.5,
    borderColor: t.line2,
    paddingHorizontal: 16,
    fontSize: 15.5,
    fontFamily: fontFamily(500),
    color: t.text,
  };
  const inputProps = {
    placeholderTextColor: t.faint,
    autoCapitalize: 'none',
    autoCorrect: false,
    editable: !disabled,
    style: inputStyle,
  } as const;
  const labelProps = { weight: 700, size: 13, color: t.dim, style: { marginBottom: 8 } } as const;

  return (
    <View>
      <Txt {...labelProps}>SERVER URL</Txt>
      <TextInput
        {...inputProps}
        accessibilityLabel="Server URL"
        value={url}
        onChangeText={onUrlChange}
        placeholder="https://babybuddy.home.lan"
        keyboardType="url"
      />

      <View accessibilityRole="radiogroup" accessibilityLabel="Sign-in method" style={{ flexDirection: 'row', gap: 6, backgroundColor: t.chip, padding: 4, borderRadius: 13, marginVertical: 16 }}>
        {(['API token', 'Username and password'] as const).map((label) => {
          const optionIsToken = label === 'API token';
          const checked = tokenMode === optionIsToken;
          return (
            <Tappable
              key={label}
              onPress={() => {
                if (!checked) onCredentialsChange(optionIsToken ? '' : { username: '', password: '' });
              }}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled }}
              style={(s) => [
                { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingHorizontal: 8 },
                (checked || (!disabled && isHovered(s))) && { backgroundColor: t.surface },
              ]}
            >
              <Txt unselectable weight={700} size={13} color={checked ? t.primary : t.dim} style={{ textAlign: 'center' }}>{label}</Txt>
            </Tappable>
          );
        })}
      </View>

      {tokenMode ? (
        <>
          <Txt {...labelProps}>API TOKEN</Txt>
          <TextInput
            key="token"
            {...inputProps}
            accessibilityLabel="API token"
            value={credentials}
            onChangeText={onCredentialsChange}
            placeholder="Paste your token…"
          />
          <Txt weight={500} size={13.5} color={t.dim} style={{ marginTop: 8, lineHeight: 20 }}>
            Find your token in Baby Buddy under Settings → User → API.
          </Txt>
        </>
      ) : (
        <>
          <Txt {...labelProps}>USERNAME</Txt>
          <TextInput
            key="username"
            {...inputProps}
            accessibilityLabel="Username"
            autoComplete="username"
            value={credentials.username}
            onChangeText={(username) => onCredentialsChange({ ...credentials, username })}
          />
          <View style={{ marginTop: 16 }}>
            <Txt {...labelProps}>PASSWORD</Txt>
            <TextInput
              {...inputProps}
              accessibilityLabel="Password"
              autoComplete="current-password"
              secureTextEntry
              value={credentials.password}
              onChangeText={(password) => onCredentialsChange({ ...credentials, password })}
            />
          </View>
        </>
      )}
    </View>
  );
}
