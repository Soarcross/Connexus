export const metadata = { title: "Privacy Policy · Connexus" }

const CONTACT = "hsconnexus@gmail.com"

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="border-t border-border pt-8 space-y-4">
            <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
            {children}
        </section>
    )
}

function List({ items }: { items: React.ReactNode[] }) {
    return (
        <ul className="list-disc pl-6 space-y-2">
            {items.map((item, i) => (
                <li key={i}>{item}</li>
            ))}
        </ul>
    )
}

export default function PrivacyPage() {
    return (
        <article className="max-w-3xl mx-auto px-4 py-16 space-y-10 leading-relaxed">
            <header className="border-2 border-border p-6 sm:p-8 space-y-3">
                <h1 className="text-4xl font-bold tracking-tight">Privacy Policy</h1>
                <p className="text-sm text-muted-foreground">Effective December 12, 2026</p>
            </header>

            <Section title="Who runs Connexus">
                <p>
                    Connexus is a student-run networking platform for high-school chapters, available at hsconnexus.com.
                    This policy explains what information the site handles and what we do with it.
                </p>
                <p>
                    Questions about this policy or your data go to{" "}
                    <a className="text-accent underline underline-offset-4" href={`mailto:${CONTACT}`}>{CONTACT}</a>.
                </p>
            </Section>

            <Section title="What we collect">
                <h3 className="text-lg font-semibold">Account data</h3>
                <p>
                    You can sign in with Google or with an email address and password. We receive your email address.
                    With Google sign-in we also receive your name and profile picture. Sign-in and password handling run
                    on Supabase, our authentication provider.
                </p>
                <h3 className="text-lg font-semibold">Profile information</h3>
                <p>
                    Your profile can hold your name, avatar, bio, graduation year, interests, what you are looking for,
                    club roles, and your chapter. Members fill in these fields themselves.
                </p>
                <h3 className="text-lg font-semibold">Posts and images</h3>
                <p>
                    Community posts you submit, including any image you attach, are stored with your account.
                    Posts are reviewed by an admin before they appear on the board.
                </p>
                <h3 className="text-lg font-semibold">Direct messages</h3>
                <p>
                    Messages you send to other members are stored so the recipient can read them.
                </p>
                <h3 className="text-lg font-semibold">Chapter applications</h3>
                <p>
                    The public /apply form collects the applicant&apos;s name, email address, role, school, city, state, and
                    a statement of motivation. To limit abuse, we also use your IP address to rate-limit submissions.
                </p>
                <h3 className="text-lg font-semibold">Contact form</h3>
                <p>The contact form collects your name, email address, a category, and your message.</p>
                <h3 className="text-lg font-semibold">Application review requests</h3>
                <p>
                    When a member asks for help with an application, we store the application title and type, an
                    optional link to the application, an optional deadline, a contact email, optional notes, and a link
                    to the document. We also store the request&apos;s status and which editor claimed it.
                </p>
            </Section>

            <Section title="How we use it">
                <p>We use this information to run the features above: sign-in, profiles and the people directory, opportunities, the community board, messaging, chapter applications, the contact form, and application reviews.</p>
                <p>
                    Editors can see the application requests they are eligible to claim, including the contact email
                    and notes on each one. Admins review community posts and chapter applications and can see contact
                    form submissions.
                </p>
            </Section>

            <Section title="Google user data">
                <p>
                    Connexus uses Google in two separate ways.
                </p>
                <p>
                    First, members can sign in with Google. We receive the name, email address, and profile picture
                    attached to your Google account and use them to create and sign you in to your Connexus account.
                </p>
                <p>
                    Second, Connexus uses the Google Drive API with the drive.file scope only. This runs from
                    Connexus&apos;s own Google account ({CONTACT}), not from your account. When a member asks Connexus to
                    create a document for an application review, Connexus creates a Google Doc in that account and shares
                    it with the contact email the member gave and with the editor who claims the request. Because of the
                    drive.file scope, Connexus can only access files it created itself. It cannot see any other files in
                    anyone&apos;s Drive.
                </p>
                <p>
                    Connexus&apos;s use and transfer of information received from Google APIs will adhere to the{" "}
                    <a
                        className="text-accent underline underline-offset-4"
                        href="https://developers.google.com/terms/api-services-user-data-policy"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Google API Services User Data Policy
                    </a>
                    , including the Limited Use requirements.
                </p>
            </Section>

            <Section title="Sharing">
                <p>We do not sell your data. We use these service providers to run Connexus:</p>
                <List
                    items={[
                        "Supabase, for the database, authentication, and file storage.",
                        "Vercel, for hosting.",
                        "Google, for sign-in and for Google Drive documents.",
                    ]}
                />
                <p>
                    Profile and post information is shown to other members through the site. A document
                    created for an application review is shared with the contact email on the request and with the
                    editor who claims it.
                </p>
            </Section>

            <Section title="Deleting your data">
                <p>
                    To delete your account, email{" "}
                    <a className="text-accent underline underline-offset-4" href={`mailto:${CONTACT}`}>{CONTACT}</a>.
                    Admins can also remove users from the platform.
                </p>
                <p>
                    Removing a user deletes their authentication account and their profile, along with their community
                    posts, every conversation they were part of and the messages in it, their application review
                    requests, and any editor appointments. If the removed user was an editor on someone else&apos;s
                    request, that request is left without an assigned editor. Opportunities a user posted are not
                    deleted automatically, so ask if you want those removed too.
                </p>
            </Section>

            <Section title="Changes to this policy">
                <p>
                    If we change this policy, we will post the new version on this page and update the effective date
                    above.
                </p>
            </Section>
        </article>
    )
}
