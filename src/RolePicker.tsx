import { ROLE_COLOR, ROLE_HINT, ROLES, type Role } from './roles'
import { t } from './i18n'

/** The four roles of a mark. Picking the one it has takes it away. */
export function RolePicker({ role, onPick, className }: { role: Role | null; onPick: (role: Role | null) => void; className?: string }) {
  return (
    <div className={`role-row${className ? ` ${className}` : ''}`} role="group" aria-label={t('What this mark is for')}>
      {ROLES.map(r => (
        <button
          key={r}
          type="button"
          className={`role-chip${role === r ? ' on' : ''}`}
          style={{ '--role': ROLE_COLOR[r] } as React.CSSProperties}
          aria-pressed={role === r}
          title={t(ROLE_HINT[r])}
          onClick={e => {
            e.stopPropagation()
            onPick(role === r ? null : r)
          }}
        >
          <span className="role-dot" aria-hidden="true" />
          {r}
        </button>
      ))}
    </div>
  )
}

/** The role a mark has, in words. */
export const RoleBadge = ({ role }: { role: Role }) => (
  <span className="role-badge" style={{ '--role': ROLE_COLOR[role] } as React.CSSProperties} title={t(ROLE_HINT[role])}>
    <span className="role-dot" aria-hidden="true" />
    {role}
  </span>
)
