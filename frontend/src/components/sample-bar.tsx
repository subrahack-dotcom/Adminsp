/** On every screen of the sample view: what is shown is made up. */
export function SampleBar() {
  return (
    <div role="status" className="access-bar" data-testid="sample-bar">
      <span><b>Sample view.</b> Made-up data, not connected to your shop server. Nothing you change is saved.</span>
    </div>
  );
}
